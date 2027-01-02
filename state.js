// state.js

// 현재 날씨는 노트와 독립적인 읽기 전용 기상 자료입니다.
// 상세 페이지와 사이드바가 같은 수치, 아이콘, 시각 검증을 사용합니다.
export const CURRENT_WEATHER_WMO = Object.freeze({0:{description:"맑음",icon:"☀️",effect:null},1:{description:"대체로 맑음",icon:"🌤️",effect:null},2:{description:"부분적 흐림",icon:"🌥️",effect:null},3:{description:"흐림",icon:"☁️",effect:null},45:{description:"안개",icon:"🌫️",effect:null},48:{description:"서리 안개",icon:"🌫️❄️",effect:null},51:{description:"가벼운 가랑비",icon:"💧",effect:"rain"},53:{description:"보통 가랑비",icon:"💧",effect:"rain"},55:{description:"강한 가랑비",icon:"💧",effect:"rain"},56:{description:"가벼운 어는 가랑비",icon:"🥶💧",effect:"rain_snow"},57:{description:"강한 어는 가랑비",icon:"🥶💧",effect:"rain_snow"},61:{description:"가벼운 비",icon:"🌧️",effect:"rain"},63:{description:"보통 비",icon:"🌧️",effect:"rain"},65:{description:"강한 비",icon:"🌧️",effect:"rain"},66:{description:"가벼운 어는 비",icon:"🥶🌧️",effect:"rain_snow"},67:{description:"강한 어는 비",icon:"🥶🌧️",effect:"rain_snow"},71:{description:"가벼운 눈",icon:"❄️",effect:"snow"},73:{description:"보통 눈",icon:"❄️",effect:"snow"},75:{description:"강한 눈",icon:"❄️",effect:"snow"},77:{description:"싸락눈",icon:"❄️",effect:"snow"},80:{description:"가벼운 소나기",icon:"🌦️",effect:"rain"},81:{description:"보통 소나기",icon:"🌦️",effect:"rain"},82:{description:"강한 소나기",icon:"⛈️",effect:"rain"},85:{description:"가벼운 소낙눈",icon:"🌨️",effect:"snow"},86:{description:"강한 소낙눈",icon:"🌨️",effect:"snow"},95:{description:"뇌우",icon:"⛈️",effect:"rain"},96:{description:"가벼운 우박 동반 뇌우",icon:"⛈️🧊",effect:"rain"},97:{description:"강한 뇌우",icon:"⛈️",effect:"rain"},99:{description:"강한 우박 동반 뇌우",icon:"⛈️🧊",effect:"rain"}});
export const CURRENT_WEATHER_FIELDS = 'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,rain,showers,snowfall,weather_code,cloud_cover,pressure_msl,surface_pressure,wind_speed_10m,wind_direction_10m,wind_gusts_10m';
export const CURRENT_WEATHER_FRESH_MS = 60 * 60000;
export const CURRENT_WEATHER_WARNING_MS = 12 * CURRENT_WEATHER_FRESH_MS;
export const CURRENT_WEATHER_PREFIX = 'mothnote_current_weather_v2:';
export const CURRENT_WEATHER_FULL_CACHE = 'weather_detail_cache_v8_trend_precip_priority_notice_fit';
const currentWeatherEvent = 'mothnote-current-weather-v2';
const numericWeather = value => (typeof value === 'number' || typeof value === 'string' && value.trim()) && Number.isFinite(Number(value)) ? Number(value) : null;
const fields = CURRENT_WEATHER_FIELDS.split(',');
export function currentWeatherDetails(code, isDay = true) {
    const n = numericWeather(code);
    if (n === null) return { description: '정보 없음', icon: '❓', effect: null };
    const detail = CURRENT_WEATHER_WMO[n];
    if (!detail) return { description: `코드 ${n}`, icon: '❓', effect: null };
    if (!isDay && (n === 0 || n === 1)) return { ...detail, icon: n === 0 ? '🌙' : '☁️🌙' };
    return detail;
}
export function formatCurrentTemperature(value) {
    const n = numericWeather(value);
    if (n === null) return null;
    const result = n.toFixed(0);
    return result === '-0' ? '0' : result;
}
export function currentWeatherKey(lat, lon) {
    return CURRENT_WEATHER_PREFIX + Number(lat) + ',' + Number(lon);
}
let weatherDateZone, weatherDateFormatter;
export function currentWeatherDate(ms, zone) {
    try {
        if (weatherDateZone !== zone || !weatherDateFormatter) {
            weatherDateFormatter = new Intl.DateTimeFormat('sv-SE', {timeZone: zone, year:'numeric', month:'2-digit', day:'2-digit'});
            weatherDateZone = zone;
        }
        return weatherDateFormatter.format(ms);
    } catch { return null; }
}
export function makeCurrentWeatherRecord(data, lat, lon, receivedAt, source = 'current', requestedAt = receivedAt) {
    const raw = data?.current ?? data?.current_weather;
    const timezone = data?.timezone;
    const offset = numericWeather(data?.utc_offset_seconds);
    const time = raw?.time;
    if (!raw || typeof timezone !== 'string' || !timezone || offset === null || Math.abs(offset) > 86400
        || typeof time !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(time)
        || !Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180
        || !Number.isFinite(receivedAt) || receivedAt <= 0 || !Number.isFinite(requestedAt) || requestedAt <= 0 || requestedAt > receivedAt) return null;
    const wall = Date.parse(time + 'Z');
    const modelTime = wall - offset * 1000;
    if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0,time.length)!==time
        || !Number.isFinite(modelTime) || modelTime > receivedAt + 15 * 60000
        || currentWeatherDate(modelTime, timezone) !== time.slice(0,10)) return null;
    const current = { time };
    for (const key of fields) current[key] = numericWeather(raw[key]);
    current.temperature_2m ??= numericWeather(raw.temperature);
    current.weather_code ??= numericWeather(raw.weathercode);
    current.wind_speed_10m ??= numericWeather(raw.windspeed);
    current.wind_direction_10m ??= numericWeather(raw.winddirection);
    current.interval = numericWeather(raw.interval);
    if (current.temperature_2m === null || current.weather_code === null || ![0,1].includes(current.is_day)) return null;
    return { lat, lon, timestamp: receivedAt, requestedAt, modelTime, timezone, utc_offset_seconds:offset,
        timezone_abbreviation:typeof data.timezone_abbreviation==='string' ? data.timezone_abbreviation : null,
        source:source === 'detail' ? 'detail' : 'current', current };
}
export function validateCurrentWeatherRecord(record, lat, lon, now = Date.now()) {
    if (!record || record.lat !== lat || record.lon !== lon || record.timestamp > now) return null;
    return makeCurrentWeatherRecord(record, lat, lon, record.timestamp, record.source, record.requestedAt);
}
export function currentWeatherIsFresh(record, now = Date.now()) {
    return !!record && record.timestamp <= now && now - record.timestamp < CURRENT_WEATHER_FRESH_MS
        && now - record.modelTime < CURRENT_WEATHER_FRESH_MS
        && record.current.time.slice(0,10) === currentWeatherDate(now, record.timezone);
}
// 모델 시각, 요청 시작 시각을 우선합니다. 같은 요청 시각이면 상세 자료를 우선합니다.
// Intl 초기화 비용은 시각 포맷 자체보다 큽니다. 위치 이동에도 메모리를 제한합니다.
const weatherReceiptFormatters = new Map();
export function currentWeatherTimeLabel(record, now=Date.now()) {
    let formatter = weatherReceiptFormatters.get(record.timezone);
    if (!formatter) {
        formatter = new Intl.DateTimeFormat('ko-KR', {
            timeZone: record.timezone, year:'numeric', month:'numeric', day:'numeric',
            hour:'numeric', minute:'numeric', second:'numeric'
        });
        if (weatherReceiptFormatters.size >= 4) weatherReceiptFormatters.delete(weatherReceiptFormatters.keys().next().value);
        weatherReceiptFormatters.set(record.timezone, formatter);
    }
    return '기상 모델 기준: '+record.current.time+' ('+record.timezone+')'
        +'\n자료 수신: '+formatter.format(record.timestamp)
        +(currentWeatherIsFresh(record,now)?'':' · 마지막 확인 자료 (최신 정보 아님)');
}
export function compareCurrentWeather(a, b) {
    if (!a) return b ? -1 : 0;
    if (!b) return 1;
    if (a === b) return 0;
    const order = a.modelTime - b.modelTime || a.requestedAt - b.requestedAt
        || Number(a.source === 'detail') - Number(b.source === 'detail') || a.timestamp - b.timestamp;
    if (order) return order;
    const first = currentWeatherFingerprint(a), second = currentWeatherFingerprint(b);
    return first > second ? 1 : first < second ? -1 : 0;
}
export function currentWeatherFingerprint(record) {
    return record ? JSON.stringify([record.timezone,record.utc_offset_seconds,record.modelTime,record.current]) : '';
}
const weatherRecords = new Map();
function rememberCurrent(key, record, raw = null, stored = raw ? record : null) {
    weatherRecords.delete(key);
    if (record) weatherRecords.set(key, {record, raw, stored});
    if (weatherRecords.size > 8) weatherRecords.delete(weatherRecords.keys().next().value);
}
export function readCurrentWeather(lat, lon, now = Date.now(), repair = false) {
    if (!Number.isFinite(lat) || Math.abs(lat)>90 || !Number.isFinite(lon) || Math.abs(lon)>180) return null;
    const key = currentWeatherKey(lat, lon);
    const previous = weatherRecords.get(key);
    let best = previous?.record?.timestamp <= now ? previous.record : null;
    try {
        const raw = localStorage.getItem(key);
        if (raw) {
            // 저장 원문과 마지막 확인 자료를 구분합니다. 정상 storage 이벤트는
            // 이미 검증한 스냅샷을 두 번째 파싱하지 않고, 역순 쓰기만 복구합니다.
            const cached = raw === previous?.raw && previous.stored?.timestamp <= now ? previous.stored : null;
            const incoming = cached ?? validateCurrentWeatherRecord(JSON.parse(raw), lat, lon, now);
            if (incoming) {
                const order = compareCurrentWeather(incoming, best);
                if (order >= 0) best = incoming;
                if (repair && order < 0 && localStorage.getItem(key) === raw) {
                    const restored = JSON.stringify(best);
                    localStorage.setItem(key, restored);
                    rememberCurrent(key,best,restored);
                } else if (!cached || best !== previous?.record) {
                    rememberCurrent(key,best,raw,incoming);
                }
            } else if (previous?.raw !== null) {
                // 미래 날짜나 손상된 원문을 검증 완료 자료처럼 재사용하지 않습니다.
                rememberCurrent(key,best);
            }
        }
    } catch { /* 실패해도 이 문서에서 확인한 마지막 정상 자료는 남깁니다. */ }
    return best;
}
function weatherBus() {
    try {
        if (window.parent && window.parent !== window && window.frameElement?.id === 'weather-iframe'
            && window.parent.location.origin === window.location.origin) return window.parent;
    } catch {}
    return window;
}
export function publishCurrentWeather(record) {
    if (!record) return null;
    const now = Date.now(), {lat,lon} = record;
    const candidate = validateCurrentWeatherRecord(record, lat, lon, now);
    const previous = readCurrentWeather(lat, lon, now);
    if (!candidate || compareCurrentWeather(candidate, previous) <= 0) return previous;
    const key = currentWeatherKey(lat,lon), raw = JSON.stringify(candidate);
    rememberCurrent(key, candidate, raw);
    try {
        localStorage.setItem(key, raw);
        // 위치별 소형 캐시만 최대 8개 보존합니다.
        const others = Object.keys(localStorage).filter(k => k.startsWith(CURRENT_WEATHER_PREFIX) && k !== key);
        if (others.length > 7) {
            const entries = others.map(key => {
                let at = 0;
                try { at = JSON.parse(localStorage.getItem(key))?.timestamp || 0; } catch {}
                return { key, at };
            });
            entries.sort((x,y) => x.at-y.at);
            for (let i=0;i<entries.length-7;i++) localStorage.removeItem(entries[i].key);
        }
    } catch {}
    // 같은 탭의 부모/iframe은 저장 실패 시에도 바로 같은 스냅샷을 전달받습니다.
    try { weatherBus().dispatchEvent(new CustomEvent(currentWeatherEvent, {detail:candidate})); } catch {}
    return readCurrentWeather(lat,lon) || candidate;
}
export function notifyCurrentWeatherFailure(lat,lon) {
    try {weatherBus().dispatchEvent(new CustomEvent(currentWeatherEvent+'-failure',{detail:{lat,lon}}));} catch {}
}
export function observeCurrentWeather(getLocation, onChange, onFailure) {
    const bus = weatherBus();
    const onRecord = event => {
        const {lat,lon} = getLocation();
        const latitude=Number(lat), longitude=Number(lon);
        const candidate = validateCurrentWeatherRecord(event.detail, latitude, longitude);
        if (!candidate) return;
        const best = readCurrentWeather(latitude,longitude);
        if (compareCurrentWeather(candidate,best) > 0) {
            rememberCurrent(currentWeatherKey(lat,lon),candidate);
            onChange(candidate);
        } else {
            onChange(best);
        }
    };
    const onStorage = event => {
        const {lat,lon} = getLocation();
        if (event.key !== currentWeatherKey(lat,lon) || !event.newValue) return;
        const record = readCurrentWeather(Number(lat),Number(lon),Date.now(),true);
        if (record) onChange(record);
    };
    const onFailed = event => {
        const {lat,lon}=getLocation();
        if (event.detail?.lat===Number(lat) && event.detail?.lon===Number(lon))
            onFailure?.(readCurrentWeather(Number(lat),Number(lon)));
    };
    bus.addEventListener(currentWeatherEvent,onRecord);
    if (onFailure) bus.addEventListener(currentWeatherEvent+'-failure',onFailed);
    window.addEventListener('storage',onStorage);
    return () => {bus.removeEventListener(currentWeatherEvent,onRecord);if (onFailure) bus.removeEventListener(currentWeatherEvent+'-failure',onFailed);window.removeEventListener('storage',onStorage)};
}
// 날씨 요청에만 적용하는 브라우저 내 위치별 중복 방지. 노트 저장과 무관합니다.
// Lock 미지원 환경에서는 기존 요청 취소/캐시 재확인 경로가 동작합니다.
export function withWeatherRequestLock(key, signal, task) {
    if (typeof navigator !== 'undefined' && navigator.locks?.request)
        return navigator.locks.request('mothnote-weather:'+key,signal?{signal}:{},task);
    return task();
}

// 전체 예보가 먼저 시작되면 뒤따른 현재값 전용 요청은 캐시를 공유합니다.
// 현재값 요청이 선행한 경우에는 전체 예보의 0ms 준비를 지연시키지 않습니다.
export function withCurrentWeatherCoverage(key, task) {
    if (typeof navigator !== 'undefined' && navigator.locks?.request)
        return navigator.locks.request('mothnote-weather:current:'+key,{ifAvailable:true},()=>task());
    return task();
}

// noteMap의 순서를 지키면서 중간 배열 없이 필요한 노트만 수집합니다.
const collectNotes = (state, favoritesOnly = false) => {
    const notes = [];
    for (const { note } of state.noteMap.values()) {
        if (!favoritesOnly || state.favorites.has(note.id)) notes.push(note);
    }
    return notes;
};

export const CONSTANTS = {
    ITEM_TYPE: { FOLDER: 'folder', NOTE: 'note' },
    MODAL_TYPE: { PROMPT: 'prompt', CONFIRM: 'confirm', ALERT: 'alert' },
    TOAST_TYPE: { SUCCESS: 'success', ERROR: 'error' },
    LS_KEY: 'newTabNoteLastSession_v11.0',
    LS_KEY_IMPORT_IN_PROGRESS: 'mothnote_import_in_progress_v1',
    // [버그 수정] 데이터 무결성을 파괴할 수 있는 위험한 전체 상태 비상 백업 키를 제거합니다.
    // 대신, 안전한 복원 절차를 위해 '변경사항'만 기록하는 새로운 키를 도입합니다.
    LS_KEY_EMERGENCY_CHANGES_BACKUP: 'mothnote_emergency_changes_backup_v1',
    
    // 설정 관련 상수
    LS_KEY_SETTINGS: 'newTabNoteSettings_v2',
    DEFAULT_SETTINGS: {
        layout: { col1: 10, col2: 10 },
        editor: { fontFamily: `-apple-system, BlinkMacSystemFont, "Segoe UI", "Roboto", "Helvetica Neue", sans-serif`, fontSize: 17 },
        weather: { lat: 37.5660, lon: 126.9784 },
        zenMode: { maxWidth: 850 }
    },

    // 가상 폴더 및 UI 관련 상수
    VIRTUAL_FOLDERS: {
        ALL:    { id: 'all-notes-virtual-id', name: '모든 노트', displayName: '📚 모든 노트', icon: '📚', canAddNote: false, getNotes: (state) => collectNotes(state) },
        // [수정] slice()를 제거하여 최근 10개가 아닌 전체 노트를 최신순으로 반환하도록 변경
        RECENT: { id: 'recent-notes-virtual-id', name: '최근 노트', displayName: '🕒 최근 노트', icon: '🕒', canAddNote: false, isSortable: false, getNotes: (state) => collectNotes(state).sort((a,b) => b.updatedAt - a.updatedAt) },
        FAVORITES: { id: 'favorites-virtual-id', name: '즐겨찾기', displayName: '⭐ 즐겨찾기', icon: '⭐', canAddNote: false, isSortable: true, getNotes: (state) => collectNotes(state, true) },
        TRASH:  { id: 'trash-virtual-id', name: '휴지통', displayName: '🗑️ 휴지통', icon: '🗑️', canAddNote: false, isSortable: false, getNotes: (state) => state.trash }
    },
    CLASSES: {
        DRAGGING: 'dragging',
        DROP_TARGET: 'drop-target',
        PINNED: 'pinned',
        ACTIVE: 'active',
        READONLY: 'readonly'
    },
    MODAL_TITLES: {
        NEW_FOLDER: '📁 새 폴더 만들기',
        PERM_DELETE: '💥 영구 삭제',
        EMPTY_TRASH: '🗑️ 휴지통 비우기',
        IMPORT_DATA: '⚠️ 데이터 가져오기',
        SHORTCUT_GUIDE: '⌨️ 단축키 안내',
        UNSAVED_CHANGES: '📝 저장되지 않은 변경사항',
        WEATHER_LOCATION: '🌦️ 날씨 지역 설정'
    },
    ID_PREFIX: {
        FOLDER: 'folder-',
        NOTE: 'note-'
    },
    DEBOUNCE_DELAY: {
        KEY_NAV: 200,
        SEARCH: 300,
        SAVE: 500,
        WEATHER_SEARCH: 500
    },
    EDITOR: {
        DOM_IDS: {
            container: 'editor-container',
            titleInput: 'note-title-input',
            contentTextArea: 'note-content-textarea',
            contentView: 'note-content-view',
            footer: 'editor-footer',
            updatedDate: 'updated-date',
            createdDate: 'created-date',
            wordCount: 'word-count',
            charCount: 'char-count',
            lineCount: 'line-count',
            saveStatus: 'save-status-indicator',
            placeholderIcon: 'placeholder-icon'
        }
    },
    DASHBOARD: {
        WEATHER_CACHE_KEY: 'weather_cache_v1',
        DOM_IDS: {
            digitalClock: 'digital-clock',
            analogClockCanvas: 'analog-clock',
            weatherContainer: 'weather-container',
            calendarGrid: 'calendar-grid',
            calendarMonthYear: 'calendar-month-year',
            prevMonthBtn: 'prev-month-btn',
            nextMonthBtn: 'next-month-btn',
        },
        WMO_MAP: CURRENT_WEATHER_WMO
    },
    AUTO_TITLE_LENGTH: 100,
    AUTO_TITLE_LENGTH_KOR: 50,
    RECENT_NOTES_COUNT: 10,
    TOAST_DURATION: 4000,
    PLACEHOLDER_EMOJIS: ['🦋', '💡', '✨', '✍️', '🌱', '🎨', '🧠', '🌟', '☕', '📖', '📝', '🧭', '🔭', '🗺️', '🤔', '🌿', '🌻', '🍃', '🌈', '🦉', '🪐', '🌌', '🧘', '🍵', '🪁', '🎈', '🚀', '💎', '🎯', '🔑', '🖋️', '✏️', '🖌️', '🎶', '💭', '🌳', '🌊', '🐚', '🌕', '🌙', '🏔️', '📚', '🔎', '📎', '🔗', '🧩', '🕯️', '🔮', '⏳', '♾️'],
    MESSAGES: {
        SUCCESS: {
            NOTE_PINNED: '📍 노트를 고정했습니다.', NOTE_UNPINNED: '📌 노트 고정을 해제했습니다.',
            NOTE_FAVORITED: '⭐ 노트를 즐겨찾기에 추가했습니다.', NOTE_UNFAVORITED: '⚝ 즐겨찾기에서 노트를 제거했습니다.',
            FOLDER_MOVED_TO_TRASH: name => `🗑️ '${name}' 폴더를 휴지통으로 이동했습니다.`,
            NOTE_MOVED_TO_TRASH: name => `🗑️ '${name}' 노트를 휴지통으로 이동했습니다.`,
            ITEM_RESTORED_FOLDER: name => `♻️ 📁 '${name}' 폴더와 노트를 복원했습니다.`,
            ITEM_RESTORED_NOTE: name => `♻️ 📝 '${name}' 노트를 복원했습니다.`,
            PERM_DELETE_ITEM_SUCCESS: '💥 항목을 영구적으로 삭제했습니다.', EMPTY_TRASH_SUCCESS: '🗑️ 휴지통을 비웠습니다.',
            NOTE_MOVED_SUCCESS: (noteTitle, folderName) => `✅ '${noteTitle}' 노트를 '${folderName}' 폴더로 이동했습니다.`,
            EXPORT_SUCCESS: '📤 데이터 내보내기 성공!', IMPORT_SUCCESS: '📥 데이터를 성공적으로 가져왔습니다!',
            SETTINGS_SAVED: '⚙️ 설정이 저장되었습니다.', SETTINGS_RESET: '⚙️ 설정이 기본값으로 복원되었습니다.',
            IMPORT_RELOAD: '✅ 데이터를 성공적으로 가져왔습니다! 앱을 다시 시작합니다.',
            WEATHER_LOCATION_UPDATED: '🌦️ 날씨 지역 정보가 업데이트되었습니다.'
        },
        ERROR: {
            FOLDER_EXISTS: name => `🤔 '${name}' 폴더는 이미 존재해요.`,
            ADD_NOTE_PROMPT: '💡 노트를 추가하려면 먼저 실제 폴더를 선택해주세요.',
            RESTORE_FAILED_NO_FOLDER: '🤔 원본 폴더를 찾을 수 없습니다. 먼저 폴더를 복원해주세요.',
            EMPTY_NAME_ERROR: '🤔 이름은 비워둘 수 없어요.',
            DUPLICATE_NAME_ERROR: name => `🤔 '${name}' 이름이 이미 존재합니다.`,
            EXPORT_FAILURE: '📤❌ 데이터 내보내기 실패.', IMPORT_FAILURE: err => `📥❌ 가져오기 실패: ${err.message}`,
            IMPORT_FILE_READ_FAILURE: '📥❌ 백업 파일을 읽을 수 없습니다.',
            INVALID_FONT_NAME: '🤔 유효하지 않은 글꼴 이름입니다. 기본값으로 복원됩니다.',
            WEATHER_CITY_NOT_FOUND: '🌦️ 도시를 찾을 수 없습니다. 다른 이름으로 검색해보세요.',
            INVALID_LATITUDE: '🤔 유효하지 않은 위도 값입니다. (-90 ~ 90)',
            INVALID_LONGITUDE: '🤔 유효하지 않은 경도 값입니다. (-180 ~ 180)',
            RESERVED_NAME: '🚫 시스템에서 사용하는 이름으로는 변경할 수 없습니다.',
            // --- [CRITICAL BUG FIX] START ---
            RENAME_CONFLICT_ON_RECOVERY: name => `'${name}'(으)로의 이름 변경을 복원할 수 없습니다. 해당 이름이 이미 다른 곳에서 사용 중입니다. 복원하려면 새 이름을 입력해주세요.`,
            RENAME_RECOVERY_CANCELED: '이름 변경 복원이 취소되었습니다.',
            // --- [CRITICAL BUG FIX] END ---
        },
        CONFIRM: {
            PERM_DELETE: name => `💥 '${name}' 항목을 영구적으로 삭제합니다. 이 작업은 되돌릴 수 없어요! 😱`,
            EMPTY_TRASH: count => `🗑️ 휴지통에 있는 모든 항목(${count}개)을 영구적으로 삭제할까요?`,
            IMPORT_DATA: '⚠️ 데이터를 가져오면 현재 모든 데이터가 교체됩니다. 계속하시겠습니까?',
        }
    }
};

export let state = {
    // --- 핵심 데이터 ---
    folders: [],
    trash: [],
    favorites: new Set(),
    lastSavedTimestamp: null,

    // --- UI/세션 상태 ---
    activeFolderId: null,
    activeNoteId: null,
    searchTerm: '',
    noteSortOrder: 'updatedAt_desc',
    lastActiveNotePerFolder: {},
    preSearchActiveNoteId: null,
    dateFilter: null,
    renamingItemId: null,
    isMarkdownView: false,

    // --- 파생/캐시 데이터 ---
    noteMap: new Map(),
    totalNoteCount: 0,
    noteCreationDates: new Set(),
    _virtualFolderCache: { all: null, recent: null, favorites: null, trash: null },

    // --- 실시간 상태 플래그 ---
    isDirty: false,
    dirtyNoteId: null,
    isPerformingOperation: false,
    isEditorBlockedByOperation: false,
};

// --- 구독 및 상태 변경 알림 로직 ---
const subscribers = new Set();
export const subscribe = (callback) => {
    subscribers.add(callback);
    return () => subscribers.delete(callback);
};
const notify = () => {
    subscribers.forEach(callback => {
        try {
            const result = callback();
            // async 구독자의 Promise 거부는 동기 try/catch로 잡히지 않습니다.
            // 처리하지 않은 Promise 거부가 전체 렌더 흐름을 불안정하게 만들지 않도록 별도로 관찰합니다.
            if (result && typeof result.catch === 'function') {
                result.catch(error => {
                    console.error("An async subscriber failed during notification:", error);
                });
            }
        } catch (error) {
            console.error("A subscriber failed during notification:", error);
        }
    });
};

// 폴더와 노트는 같은 커밋에서 색인을 갱신합니다. 중복 ID가 있는 방어적
// 경로에서도 기존 findIndex와 마찬가지로 첫 번째 폴더를 선택합니다.
const folderIndices = new Map();
const MIN_INDEXED_FOLDERS = 64;
export let noteMapGeneration = {};
export const buildNoteMap = () => {
    // 날짜 인덱스는 노트 원본이 실제로 재구축될 때만 무효화합니다.
    noteMapGeneration = {};
    state._virtualFolderCache = { all: null, recent: null, favorites: null, trash: null };
    state.noteMap.clear();
    folderIndices.clear();

    let mappedNoteCount = 0;
    if (!Array.isArray(state.folders)) {
        state.totalNoteCount = 0;
        return;
    }

    const indexFolders = state.folders.length >= MIN_INDEXED_FOLDERS;
    for (let folderIndex = 0; folderIndex < state.folders.length; folderIndex++) {
        const folder = state.folders[folderIndex];
        if (indexFolders && folder && !folderIndices.has(folder.id)) folderIndices.set(folder.id, folderIndex);
        if (!folder || !folder.id || !Array.isArray(folder.notes)) continue;
        for (let noteIndex = 0; noteIndex < folder.notes.length; noteIndex++) {
            const note = folder.notes[noteIndex];
            if (!note || !note.id) continue;
            state.noteMap.set(note.id, { note, folderId: folder.id, folderIndex, noteIndex });
            mappedNoteCount += 1;
        }
    }

    // noteMap과 전체 노트 수는 같은 원본(folders)에서 함께 파생되어야 합니다.
    // folders만 갱신한 호출부가 totalNoteCount를 빠뜨려도 가상 폴더/카운터가 낡지 않도록 보장합니다.
    state.totalNoteCount = mappedNoteCount;
};

export const setState = (newState) => {
    if (!newState || typeof newState !== 'object' || Array.isArray(newState)) {
        console.warn('setState ignored an invalid state patch:', newState);
        return;
    }

    // [BUG FIX] folders 데이터가 업데이트되었는지 확인합니다.
    const foldersJustUpdated = 'folders' in newState;
    const trashJustUpdated = 'trash' in newState;
    const favoritesJustUpdated = 'favorites' in newState;

    if (trashJustUpdated) trashLookups.clear();
    Object.assign(state, newState);

    // [BUG FIX] folders가 변경되었다면, UI에 알리기(notify) 전에 noteMap을 먼저 재구축합니다.
    // 이렇게 하면 상태와 파생 데이터(noteMap)의 일관성이 항상 보장됩니다.
    if (foldersJustUpdated) {
        buildNoteMap();
    } else if (trashJustUpdated || favoritesJustUpdated) {
        // 세대 객체는 새로 만들어 검색/날짜 캐시의 무효화 계약을 그대로 유지하되,
        // 변경되지 않은 원본의 전체 노트·최근 노트 배열과 정렬 결과는 재사용합니다.
        const previous = state._virtualFolderCache;
        state._virtualFolderCache = {
            all: previous.all, recent: previous.recent,
            favorites: favoritesJustUpdated ? null : previous.favorites,
            trash: trashJustUpdated ? null : previous.trash
        };
    }

    notify();
};

// --- 데이터 검색 헬퍼 ---
const _findNoteInState = (id) => {
    const entry = state.noteMap.get(id);
    if (!entry) return { item: null, folder: null, index: -1 };
    
    // 정규화된 데이터의 위치 인덱스를 재사용하고, 위치가 바뀌었으면 기존 탐색으로 복귀합니다.
    const indexedFolder = state.folders[entry.folderIndex];
    const folder = indexedFolder?.id === entry.folderId
        ? indexedFolder : _findFolderInState(entry.folderId).item;
    if (!folder) return { item: null, folder: null, index: -1 };

    const index = folder.notes[entry.noteIndex]?.id === id
        ? entry.noteIndex : folder.notes.findIndex(n => n.id === id);
    return { item: entry.note, folder, index };
};

const _findFolderInState = (id) => {
    const indexedPosition = folderIndices.get(id);
    // 정제·커밋된 배열에서는 O(1); 예외적으로 위치가 바뀌었거나 아직 색인이
    // 없으면 기존 선형 조회를 사용합니다.
    const index = indexedPosition !== undefined && state.folders[indexedPosition]?.id === id
        ? indexedPosition : state.folders.findIndex(f => f.id === id);
    return { item: index >= 0 ? state.folders[index] : null, index };
};

const inferTrashItemType = (item) => {
    if (!item || typeof item !== 'object') return null;
    if (item.type === CONSTANTS.ITEM_TYPE.FOLDER || Array.isArray(item.notes)) return CONSTANTS.ITEM_TYPE.FOLDER;
    if (item.type === CONSTANTS.ITEM_TYPE.NOTE || 'content' in item || 'title' in item) return CONSTANTS.ITEM_TYPE.NOTE;
    return null;
};

// 커밋된 휴지통 배열은 다음 setState({ trash })까지 읽기 전용입니다.
// 작거나 조회가 드문 휴지통은 기존 선형 탐색을 유지하고, 큰 목록에서 서로 다른
// ID 조회가 반복될 때만 유형별 색인을 만듭니다. 최초 일치 우선순위도 유지합니다.
const trashLookups = new Map();
const _findInTrash = (id, expectedType = null) => {
    const trash = state.trash;
    if (!trash.length) return { item: null, index: -1 };
    let lookup = trashLookups.get(expectedType);
    if (!lookup || lookup.source !== trash || lookup.length !== trash.length) {
        lookup = { source: trash, length: trash.length, queries: 0, last: null, indices: null };
        trashLookups.set(expectedType, lookup);
    }
    const matches = item => item && item.id === id
        && (!expectedType || inferTrashItemType(item) === expectedType);
    let index;
    if (lookup.indices) {
        // Map은 NaN을 동일 키로 취급하지만 기존 strict equality는 그렇지 않습니다.
        index = id === id ? (lookup.indices.get(id) ?? -1) : -1;
    } else if (lookup.last?.id === id
        && (lookup.last.index < 0 || matches(trash[lookup.last.index]))) {
        index = lookup.last.index;
    } else if (++lookup.queries >= 4 && trash.length >= 64) {
        const indices = new Map();
        for (let i = 0; i < trash.length; i++) {
            const item = trash[i];
            if (item && (!expectedType || inferTrashItemType(item) === expectedType)
                && !indices.has(item.id)) indices.set(item.id, i);
        }
        lookup.indices = indices;
        lookup.last = null;
        index = id === id ? (indices.get(id) ?? -1) : -1;
    } else {
        index = trash.findIndex(matches);
        lookup.last = { id, index };
    }
    return { item: index >= 0 ? trash[index] : null, index };
};

const _findInVirtualFolders = (id) => {
    const virtualFolderDef = Object.values(CONSTANTS.VIRTUAL_FOLDERS).find(vf => vf.id === id);
    if (!virtualFolderDef) return null;

    const cacheKey = virtualFolderDef.id.split('-')[0];
    let notes = state._virtualFolderCache[cacheKey];
    if (!notes) {
        notes = virtualFolderDef.getNotes(state);
        state._virtualFolderCache[cacheKey] = notes;
    }
    
    return { 
        item: { ...virtualFolderDef, notes, isVirtual: true }, 
        index: -1 
    };
}

const findItem = (id, type) => {
    if (!id) return { item: null, index: -1, folder: null, isInTrash: false };

    if (type === CONSTANTS.ITEM_TYPE.FOLDER) {
        const virtualResult = _findInVirtualFolders(id);
        if (virtualResult) return { ...virtualResult, isInTrash: false };
    }

    const { item: trashedItem, index: trashIndex } = _findInTrash(id, type);
    if (trashedItem) {
        return { item: trashedItem, index: trashIndex, folder: null, isInTrash: true };
    }

    if (type === CONSTANTS.ITEM_TYPE.FOLDER) {
        const { item, index } = _findFolderInState(id);
        return { item, index, folder: null, isInTrash: false };
    }

    if (type === CONSTANTS.ITEM_TYPE.NOTE) {
        const { item, folder, index } = _findNoteInState(id);
        return { item, index, folder, isInTrash: false };
    }

    return { item: null, index: -1, folder: null, isInTrash: false };
};

export const findFolder = (id) => findItem(id, CONSTANTS.ITEM_TYPE.FOLDER);
export const findNote = (id) => findItem(id, CONSTANTS.ITEM_TYPE.NOTE);

export const getFirstNonEmptyNoteLine = (content) => {
    for (const match of String(content ?? '').matchAll(/[^\r\n]+/g)) {
        const line = match[0].trim();
        if (line) return line;
    }
    return '';
};

// --- [버그 수정] 순환 참조 해결을 위해 storage.js에서 이동 ---
/**
 * 앱의 전체 상태(활성 노트, 휴지통)를 확인하여
 * 충돌하지 않는 고유한 ID를 생성하고 반환합니다.
 */
export const generateUniqueId = (prefix, existingIds) => {
    // [안정성 강화] existingIds가 유효한 Set이 아닌 경우(undefined, null 등) 예외를 방지하기 위한 방어 코드
    const checkSet = (existingIds && typeof existingIds.has === 'function') ? existingIds : new Set();

    // crypto.randomUUID가 있으면 사용 (더 강력한 고유성)
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
        let id;
        do {
            // [BUG FIX] 생성된 UUID 앞에 prefix를 일관되게 추가합니다.
            id = `${prefix}${globalThis.crypto.randomUUID()}`;
        } while (checkSet.has(id));
        return id;
    }
    
    // Fallback: 기존 방식보다 고유성을 강화
    let id;
    do {
        id = `${prefix}${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
    } while (checkSet.has(id));
    
    return id;
};
