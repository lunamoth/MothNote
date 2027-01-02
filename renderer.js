// renderer.js

import { state, setState, findFolder, findNote, CONSTANTS, noteMapGeneration } from './state.js';
import {
    folderList, noteList, addNoteBtn, emptyTrashBtn, notesPanelTitle, noteSortSelect,
    editorContainer, placeholderContainer, noteTitleInput, noteContentTextarea, noteContentView,
    itemTemplate, saveStatusIndicator,
    formatDate, sortNotes, showToast
} from './components.js';
import { toYYYYMMDD, getNotesForDate, preserveUnchangedEditorTitle, preserveUnchangedEditorContent } from './itemActions.js';
import { setSanitizedHtml } from './sanitizer.js';
// [수정] 정적 임포트를 제거합니다. 이제 동적으로 불러올 것입니다.
// import { marked } from './marked.esm.js';

// [수정] marked 모듈을 저장할 변수를 선언합니다. 한 번 로드하면 재사용합니다.
let markedModule = null;
// 현재 미리보기에서 정제와 DOM 반영까지 끝낸 결과만 보관합니다.
// 동일한 노트/본문의 상태 갱신은 이미 정제된 DOM을 유지하며, 새 본문은 반드시 다시 정제합니다.
let lastParsedPreview = null;
const MAX_CACHED_PREVIEW_LENGTH = 512 * 1024;
// 비동기 Markdown 파서 로딩 중 다른 노트로 이동했을 때, 늦게 끝난 이전 렌더가
// 현재 미리보기를 덮어쓰지 못하도록 렌더 세대 번호를 추적합니다.
let renderEditorRevision = 0;
// 포커스된 입력값이 어느 노트의 편집 버퍼인지 추적합니다.
// 활성 노트가 바뀌면 포커스 여부와 관계없이 새 노트의 값으로 교체해야 합니다.
let editorBoundNoteId = null;
const HIGHLIGHT_TERM_MAX_LENGTH = 50; // [버그 수정] 하이라이트를 적용할 최대 검색어 길이 상수 추가
// 한 제목의 검색 일치마다 DOM 노드를 무제한 생성하면 긴 제목 하나만으로도
// 검색 화면이 멈출 수 있습니다. 나머지 텍스트는 강조 없이 그대로 표시합니다.
const MAX_HIGHLIGHT_MATCHES = 200;
const NOTE_SNIPPET_MAX_LENGTH = 180;

// ECMAScript의 \s와 같은 공백을 사용합니다. U+2028/2029는 단어만 구분합니다.
const isWordSpace = c => c === 32 || (c >= 9 && c <= 13)
    || (c >= 160 && (c === 160 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a)
        || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff));

// 짧은 메모와 일반 문서는 한 번의 순회로 단어와 줄을 함께 셉니다.
// 줄바꿈은 CRLF 한 쌍을 한 줄로 계산하며, 글자 수는 원문 길이를 그대로 사용합니다.
let lastTextStatistics = null;
const getTextStatistics = (content) => {
    const text = String(content ?? '');
    // 같은 본문의 상태/선택 갱신에서는 전체 문자열을 다시 스캔하지 않습니다.
    if (lastTextStatistics?.text === text) return lastTextStatistics.result;
    let wordCount = 0;
    let lineCount = text ? 1 : 0;
    if (text.length > 128 && !/\s/.test(text)) {
        // 공백 없는 긴 주소 등은 개행도 없는 한 단어입니다.
        wordCount = 1;
    } else if (text.length <= 128 || /\S\s/.test(text.slice(0, 128))) {
        let inWord = false;
        for (let i = 0; i < text.length; i++) {
            const c = text.charCodeAt(i);
            if (isWordSpace(c)) {
                if (c === 13 || (c === 10 && text.charCodeAt(i - 1) !== 13)) lineCount++;
                inWord = false;
            } else if (!inWord) {
                wordCount++;
                inWord = true;
            }
        }
    } else {
        // 앞부분에 단어 경계가 드문 긴 문자열에는 기존 정규식을 사용합니다.
        const words = /\S+/g;
        const breaks = /\r\n?|\n/g;
        while (words.test(text)) wordCount++;
        while (breaks.test(text)) lineCount++;
    }
    const result = { charCount: text.length, wordCount, lineCount };
    lastTextStatistics = { text, result };
    return result;
};

// 첫 유효 행이 수 MB여도 목록용으로는 앞부분만 잘라 씁니다. 잘린 위치에 공백만
// 남았을 때는 같은 행에 실제 문자가 더 있는 경우에만 말줄임표를 붙입니다.
const getFirstNonEmptyLineSnippet = content => {
    const start = content.search(/\S/);
    if (start < 0) return '';
    const end = start + NOTE_SNIPPET_MAX_LENGTH;
    const prefix = content.slice(start, end);
    const lineBreak = prefix.search(/[\r\n]/);
    if (lineBreak !== -1) return prefix.slice(0, lineBreak).trimEnd();
    if (end >= content.length) return prefix.trimEnd();
    const moreOnLine = /[^\S\r\n]*\S/y;
    moreOnLine.lastIndex = end;
    return moreOnLine.test(content) ? prefix.trimEnd() + '…' : prefix.trimEnd();
};

// [수정] marked 모듈을 안전하게 로드하는 비동기 함수를 추가합니다.
async function getMarkedParser() {
    if (markedModule) {
        return markedModule;
    }
    try {
        // 동적 import()를 사용하여 모듈 로드를 시도합니다.
        const marked = await import('./marked.esm.js');
        // marked는 Markdown을 HTML로 변환만 하며, 출력 HTML 정제는 별도로 수행합니다.
        marked.marked.setOptions({
            mangle: false,
            headerIds: false
        });
        markedModule = marked.marked; // 실제 marked 객체를 할당
        return markedModule;
    } catch (error) {
        console.error("Markdown parser (marked.js)를 로드하는 데 실패했습니다.", error);
        showToast("미리보기 기능을 로드할 수 없습니다. 파일이 누락되었을 수 있습니다.", CONSTANTS.TOAST_TYPE.ERROR, 6000);
        
        // 미리보기 버튼을 비활성화하여 사용자 혼란을 방지합니다.
        const markdownToggleBtn = document.getElementById('markdown-toggle-btn');
        if (markdownToggleBtn) {
            markdownToggleBtn.disabled = true;
            markdownToggleBtn.title = "미리보기 기능 로드 실패";
            markdownToggleBtn.style.opacity = '0.5';
            markdownToggleBtn.style.cursor = 'not-allowed';
        }
        // 실패 시, 미리보기 모드를 강제로 해제합니다.
        if (state.isMarkdownView) {
            setState({ isMarkdownView: false });
        }
        return null; // 실패했음을 알리기 위해 null 반환
    }
}


// 제목과 미리보기에서 같은 검색식을 사용하되 일치 개수 제한에 도달한 뒤에도
// 다음 문자열의 첫 글자부터 검색합니다.
let lastHighlightTerm, lastHighlightRegex;
const getHighlightRegex = term => {
    if (lastHighlightTerm !== term) {
        const escapedTerm = term.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
        lastHighlightRegex = new RegExp(`(${escapedTerm})`, 'gi');
        lastHighlightTerm = term;
    }
    lastHighlightRegex.lastIndex = 0;
    return lastHighlightRegex;
};

const highlightText = (container, text, term) => {
    const safeText = text ?? '';
    // [버그 수정] 검색어가 없거나, 텍스트가 없거나, 검색어가 너무 길면 하이라이트 없이 텍스트만 표시
    if (!term || !safeText || term.length > HIGHLIGHT_TERM_MAX_LENGTH) {
        container.textContent = safeText;
        return;
    }

    const regex = getHighlightRegex(term);
    let match = regex.exec(safeText);
    // 제목 또는 본문 한쪽만 일치할 때는 나머지 표시 문자열을 그대로 씁니다.
    // 일치가 없으면 불필요한 Fragment와 Text 노드를 만들지 않습니다.
    if (!match) {
        container.textContent = safeText;
        return;
    }
    const fragment = document.createDocumentFragment();
    let lastIndex = 0;
    let highlightedCount = 0;

    do {
        // 마지막 인덱스와 현재 찾은 부분 사이의 텍스트 (일치하지 않는 부분)
        if (match.index > lastIndex) {
            fragment.appendChild(document.createTextNode(safeText.substring(lastIndex, match.index)));
        }

        // 일치하는 부분
        const mark = document.createElement('mark');
        mark.textContent = match[0];
        fragment.appendChild(mark);

        lastIndex = regex.lastIndex;
        highlightedCount += 1;
    } while (highlightedCount < MAX_HIGHLIGHT_MATCHES && (match = regex.exec(safeText)) !== null);

    // 마지막으로 찾은 부분 이후의 나머지 텍스트
    if (lastIndex < safeText.length) {
        fragment.appendChild(document.createTextNode(safeText.substring(lastIndex)));
    }

    container.replaceChildren(fragment);
};

const _updateFolderListItemElement = (li, item, isBeingRenamed) => {
    const nameSpan = li.querySelector('.item-name');
    const countSpan = li.querySelector('.item-count');

    const isVirtual = virtualFolderIds.has(item.id);
    
    if (isBeingRenamed) {
        nameSpan.textContent = item.name;
    } else {
        const displayName = item.displayName || (isVirtual ? item.name : `📁 ${item.name}`);
        highlightText(nameSpan, displayName, '');
    }
    
    nameSpan.title = isVirtual ? (item.displayName || item.name) : item.name;
    
    let count = -1;
    const { ALL, TRASH, RECENT, FAVORITES } = CONSTANTS.VIRTUAL_FOLDERS;
    if (item.id === ALL.id) count = state.totalNoteCount;
    else if (item.id === TRASH.id) count = state.trash.length;
    else if (item.id === FAVORITES.id) count = state.favorites.size;
    else if (item.id !== RECENT.id) count = item.notes?.length ?? 0;
    
    if (count > -1) {
        countSpan.textContent = `(${count})`;
        countSpan.style.display = 'inline';
    } else {
        countSpan.style.display = 'none';
    }
};

// 탐색에서 검색한 결과를 렌더러도 재사용합니다. 소문자로 변환한 대용량
// 본문은 보관하지 않고, 일치 여부와 필요한 본문 위치만 현재 검색에 한해 유지합니다.
// 한글·숫자와 일부 기호는 소문자 변환으로 새로 생기거나 바뀌지 않습니다.
// 일치 앞에 소문자로 펼쳐지는 İ가 있으면 기존 변환 문자열의 위치를 그대로 사용합니다.
const canSearchLiterally = term => /^[가-힣ㄱ-ㅎㅏ-ㅣぁ-ゖァ-ヺー一-鿿0-9 ._/-]+$/.test(term);
const indexInSearchContent = (content, search, from = 0) => {
    const { normalized, literal, basicPattern } = search;
    if (literal) {
        const index = content.indexOf(normalized, from);
        if (index <= from) return index;
        if (index < 64 || index < content.length / 4) {
            if (content.lastIndexOf('\u0130', index - 1) < 0) return index;
        } else {
            const expanded = content.indexOf('\u0130', from);
            if (expanded < 0 || expanded > index) return index;
        }
        // 변환 후의 위치는 다음 검색에서 원문 시작점으로 쓸 수 없습니다.
        search.canResume = false;
    } else if (basicPattern && content.length >= 512) {
        const index = content.search(basicPattern);
        // 일치한 지점 뒤의 İ·K는 최초 위치에 영향을 주지 않습니다.
        if (index === 0) return index;
        if (index > 0 && index < 64) {
            if (content.lastIndexOf('\u0130', index - 1) < 0
                && content.lastIndexOf('\u212a', index - 1) < 0) return index;
        } else if (!content.includes('\u0130') && !content.includes('\u212a')) {
            return index;
        }
    }
    return content.toLowerCase().indexOf(normalized);
};
let searchCache = null;
export const filterNotesBySearch = (source, term) => {
    if (!term) { searchCache = null; return source; }
    const generation = state._virtualFolderCache;
    const previous = searchCache?.source === source && searchCache.generation === generation ? searchCache : null;
    if (previous?.term === term) return previous.result;
    const normalized = term.toLowerCase();
    if (previous?.normalized === normalized) {
        previous.term = term;
        return previous.result;
    }
    const literal = canSearchLiterally(normalized);
    // 정규식 메타 문자를 포함하지 않는 짧은 영문·한글 혼합 검색어만 허용합니다.
    // /u를 쓰면 ſ처럼 toLowerCase()와 다르게 일치하는 글자가 생깁니다.
    const basicPattern = !literal && /^[a-z가-힣ㄱ-ㅎㅏ-ㅣ0-9 _/-]{3,32}$/.test(normalized)
        ? new RegExp(normalized, 'i') : null;
    const positions = new WeakMap();
    // 같은 원본에서 검색어가 길어지면 이전 결과의 부분집합만 확인합니다.
    // 소문자 변환 후의 포함 관계로 검사해 Unicode 및 대소문자도 기존과 동일하게 처리합니다.
    const candidates = previous && normalized.includes(previous.normalized) ? previous.result : source;
    // 한글 등 대소문자 변환이 없는 검색어 뒤에만 덧붙인 경우, 긴 본문의
    // 이전 첫 일치보다 앞에서 새 일치가 시작될 수 없습니다. 이전 캐시는 연결하지 않습니다.
    const resume = literal && previous?.canResume && normalized.startsWith(previous.normalized);
    const next = { source, term, generation, normalized, literal, basicPattern, positions, canResume: literal };
    const result = candidates.filter(note => {
        const title = note.title ?? note.name ?? '';
        if ((literal ? title : title.toLowerCase()).includes(normalized)) return true;
        const start = resume ? previous.positions.get(note) ?? 0 : 0;
        if (start < 0) return false;
        const index = indexInSearchContent(note.content ?? '', next, start);
        if (index < 0) return false;
        positions.set(note, index);
        return true;
    });
    next.result = result;
    searchCache = next;
    return result;
};
const getSnippetSearchIndex = (item, content, term) => {
    if (!term || !content) return -1;
    if (searchCache?.term === term && searchCache.generation === state._virtualFolderCache) {
        const known = searchCache.positions.get(item);
        if (known !== undefined) return known;
        const index = indexInSearchContent(content, searchCache);
        // 제목으로만 검색된 노트와 임시로 유지된 편집 노트도 기존과 같은 위치를 사용합니다.
        searchCache.positions.set(item, index);
        return index;
    }
    return content.toLowerCase().indexOf(term.toLowerCase());
};

// 목록을 다시 그리거나 검색어를 바꿔도 동일한 노트의 첫 줄은 재사용합니다.
// WeakMap은 삭제/교체된 노트의 수명을 연장하지 않으며, 본문 변경 시 즉시 다시 계산합니다.
// 세대 키를 강하게 보관하면 이전 날짜 색인에 든 모든 노트까지 남을 수 있습니다.
const snippetsByGeneration = new WeakMap();
const getCachedNoteSnippet = (item, content) => {
    // 짧은 본문은 색인 관리보다 직접 조회가 가볍습니다. 큰 목록에서도
    // 세대당 최대 4096개만 캐시해 추가 메모리 비용을 제한합니다.
    if (content.length < 1024) return getFirstNonEmptyLineSnippet(content);
    let cache = snippetsByGeneration.get(noteMapGeneration);
    if (!cache) {
        cache = { entries: new WeakMap(), size: 0 };
        snippetsByGeneration.set(noteMapGeneration, cache);
    }
    const cached = cache.entries.get(item);
    if (cached?.content === content) return cached.snippet;
    const snippet = getFirstNonEmptyLineSnippet(content);
    if (cached || cache.size < 4096) {
        if (!cached) cache.size++;
        cache.entries.set(item, { content, snippet });
    }
    return snippet;
};

const _updateNoteListItemElement = (li, item, isBeingRenamed) => {
    // 노트 원형에서 수량 표시를 제거한 뒤에는 제목과 미리보기만 남습니다.
    const details = li.firstElementChild;
    const nameSpan = details.firstElementChild;
    
    const isTrashView = state.activeFolderId === CONSTANTS.VIRTUAL_FOLDERS.TRASH.id;

    // --- [핵심 버그 수정] ---
    // 휴지통에 있는 항목의 실제 타입을 유추하여 올바른 이름을 표시합니다.
    let effectiveType = item.type;
    let displayName = '';
    let displayTitle = '';

    if (isTrashView) {
        if (!effectiveType) {
            // 타입이 없는 경우, .notes 배열 유무로 폴더/노트 구분
            effectiveType = Array.isArray(item.notes) ? 'folder' : 'note';
        }
        
        if (effectiveType === 'folder') {
            displayName = `📁 ${item.name || '제목 없는 폴더'}`;
            displayTitle = item.name || '제목 없는 폴더';
        } else { // note
            displayName = item.title || '📝 제목 없음';
            displayTitle = item.title || '📝 제목 없음';
        }
    } else {
        // 휴지통이 아닌 경우 기존 로직 유지
        displayName = item.title || '📝 제목 없음';
        displayTitle = item.title || '📝 제목 없음';
    }

    if (isBeingRenamed) {
        nameSpan.textContent = item.title ?? item.name ?? '';
    } else {
        highlightText(nameSpan, displayName, state.searchTerm);
    }
    nameSpan.title = displayTitle;
    // --- [수정 끝] ---

    // 기본 버튼 문구와 아이콘은 원형에 이미 들어 있습니다.
    if (item.isPinned && !isTrashView) {
        const pinBtn = li.querySelector('.pin-btn');
        pinBtn.textContent = '📍';
        pinBtn.title = '📍 노트 고정 해제';
        li.classList.add(CONSTANTS.CLASSES.PINNED);
        pinBtn.classList.add('pinned');
    }
    if (state.favorites.has(item.id) && !isTrashView) {
        const favoriteBtn = li.querySelector('.favorite-btn');
        favoriteBtn.textContent = '⭐';
        favoriteBtn.title = '⭐ 즐겨찾기에서 제거';
        favoriteBtn.classList.add('favorited');
    }

    updateNoteSnippet(li, details.lastElementChild, item);
};

const updateNoteSnippet = (li, snippetDiv, item) => {
    const content = item.content || '';
    const term = state.searchTerm;
    let snippetText = '';
    let showSnippet = false;

    const index = getSnippetSearchIndex(item, content, term);
    if (index >= 0) {
        const start = Math.max(0, index - 20);
        const end = Math.min(content.length, index + term.length + 30);
        snippetText = (start > 0 ? '...' : '') + content.substring(start, end) + (end < content.length ? '...' : '');
        showSnippet = true;
    } else if (content) {
        const firstNonEmptyLine = getCachedNoteSnippet(item, content);

        if (firstNonEmptyLine) {
            snippetText = firstNonEmptyLine;
            showSnippet = true;
        }
    }
    
    if (showSnippet) {
        highlightText(snippetDiv, snippetText, term);
        snippetDiv.style.display = 'block';
        li.classList.add('has-snippet');
    } else if (li.classList.contains('has-snippet')) {
        // 공백만 있는 본문도 공백 검색 중에는 일치할 수 있습니다.
        snippetDiv.textContent = '';
        snippetDiv.style.display = 'none';
        li.classList.remove('has-snippet');
    }
};

const updateListItemElement = (li, item, type) => {
    const isActive = item.id === (type === CONSTANTS.ITEM_TYPE.FOLDER ? state.activeFolderId : state.activeNoteId);
    const isFolderAndDateFiltering = type === CONSTANTS.ITEM_TYPE.FOLDER && state.dateFilter;
    li.classList.toggle(CONSTANTS.CLASSES.ACTIVE, isActive && !isFolderAndDateFiltering);
    
    const isVirtual = virtualFolderIds.has(item.id);
    const isTrashView = state.activeFolderId === CONSTANTS.VIRTUAL_FOLDERS.TRASH.id;
    const isBeingRenamed = state.renamingItemId === item.id;
    
    // [BUG FIX] 휴지통에서는 어떤 아이템도 드래그할 수 없도록 로직 수정
    const isDraggable = !isVirtual && !isTrashView;
    
    li.draggable = isDraggable && !isBeingRenamed;

    if (type === CONSTANTS.ITEM_TYPE.FOLDER) {
        _updateFolderListItemElement(li, item, isBeingRenamed);
    } else {
        _updateNoteListItemElement(li, item, isBeingRenamed);
    }
};

const createActionButton = ({ className, textContent, title }) => {
    const button = document.createElement('button');
    button.className = `icon-button ripple-effect ${className}`;
    button.textContent = textContent;
    button.title = title;
    return button;
};

const getActionButtonsConfig = (item, type, isTrashView) => {
    const buttons = [];
    if (isTrashView) {
        if (item.id === CONSTANTS.VIRTUAL_FOLDERS.TRASH.id) {
            return [];
        }
        // [수정] 여기서도 타입을 유추하여 올바른 문자열을 표시
        let itemTypeStr = '항목';
        let effectiveType = item.type;
        if (!effectiveType) {
            effectiveType = Array.isArray(item.notes) ? 'folder' : 'note';
        }
        itemTypeStr = effectiveType === 'folder' ? '폴더' : '노트';
        
        buttons.push({ className: 'restore-item-btn', textContent: '♻️', title: `♻️ ${itemTypeStr} 복원` });
        buttons.push({ className: 'perm-delete-item-btn', textContent: '❌', title: '💥 영구 삭제' });
    } else {
        if (type === CONSTANTS.ITEM_TYPE.NOTE) {
            buttons.push({ className: 'favorite-btn', textContent: '☆', title: '☆ 즐겨찾기에 추가' });
            buttons.push({ className: 'pin-btn', textContent: '📌', title: '📌 노트 고정' });
        }
        if (!virtualFolderIds.has(item.id)) {
            const itemTypeStr = type === CONSTANTS.ITEM_TYPE.NOTE ? '노트' : '폴더';
            buttons.push({ className: 'delete-item-btn', textContent: '🗑️', title: `🗑️ ${itemTypeStr} 휴지통으로` });
        }
    }
    return buttons;
};

const rowTemplates = new Map();
const virtualFolderIds = new Set(Object.values(CONSTANTS.VIRTUAL_FOLDERS).map(folder => folder.id));

const createListItemElement = (item, type) => {
    const isTrashView = type === CONSTANTS.ITEM_TYPE.NOTE && state.activeFolderId === CONSTANTS.VIRTUAL_FOLDERS.TRASH.id;
    const isVirtual = virtualFolderIds.has(item.id);
    const key = isTrashView ? (Array.isArray(item.notes) ? 'trash-folder' : 'trash-note')
        : isVirtual ? 'virtual' : type;
    // 고정 버튼이 같은 행은 사용자 데이터가 없는 원형만 만들어 재사용합니다.
    let template = rowTemplates.get(key);
    if (!template) {
        template = document.importNode(itemTemplate.content.firstElementChild, true);
        template.tabIndex = -1;
        template.querySelector(type === CONSTANTS.ITEM_TYPE.NOTE ? '.item-count' : '.item-snippet').remove();
        // 들여쓰기용 텍스트 노드도 수천 번 복제하지 않도록 원형에서만 정리합니다.
        for (const parent of [template, ...template.querySelectorAll('div')]) {
            for (const child of [...parent.childNodes]) {
                if (child.nodeType === Node.TEXT_NODE && !child.textContent.trim()) child.remove();
            }
        }
        const actions = template.querySelector('.item-actions');
        for (const config of getActionButtonsConfig(item, type, isTrashView)) {
            actions.appendChild(createActionButton(config));
        }
        rowTemplates.set(key, template);
    }
    const li = template.cloneNode(true);

    li.dataset.id = item.id;
    // [수정] 타입이 없는 레거시 데이터를 위해 타입을 유추해서 data-type에 설정
    // 폴더 목록의 가상 폴더 정의에는 notes 배열이 없고 getNotes만 있습니다.
    // 배열 유무로 타입을 추론하면 가상 폴더가 노트로 분류되어 키보드 이동에서 빠집니다.
    let effectiveType = type === CONSTANTS.ITEM_TYPE.FOLDER ? CONSTANTS.ITEM_TYPE.FOLDER : item.type;
    if (!effectiveType) {
        effectiveType = Array.isArray(item.notes) ? 'folder' : 'note';
    }
    li.dataset.type = effectiveType;
    updateListItemElement(li, item, type);
    return li;
};

const updatePinDivider = (listElement, items) => {
    const pinDividerId = 'pin-divider';
    // 두 호출부 모두 노트 행만 담은 새 목록으로 교체한 직후입니다.
    
    if (state.activeFolderId !== CONSTANTS.VIRTUAL_FOLDERS.TRASH.id) {
        const firstUnpinnedIndex = items.findIndex(item => !item.isPinned);
        if (firstUnpinnedIndex > 0 && firstUnpinnedIndex < items.length) {
            const divider = document.createElement('li');
            divider.id = pinDividerId;
            divider.className = 'pin-divider';
            const firstUnpinnedEl = listElement.children[firstUnpinnedIndex];
            if(firstUnpinnedEl) {
                listElement.insertBefore(divider, firstUnpinnedEl);
            }
        }
    }
};

const renderList = (listElement, items, type, previous = null) => {
    const fragment = document.createDocumentFragment();
    // 현재 표시 중인 목록만 색인합니다. 전체 교체 시 이전 행과 색인은 함께 해제됩니다.
    const rows = new Map();
    items.forEach((item, index) => {
        let row = previous?.rows.get(item.id);
        if (row && row.parentElement === listElement && row.dataset.id === item.id) {
            // 원본과 즐겨찾기가 같은 검색에서는 제목·본문 강조와 선택만 바뀝니다.
            // 기존 버튼을 복제하지 않고 다음 목록으로 옮깁니다.
            fragment.appendChild(row);
            row.classList.toggle(CONSTANTS.CLASSES.ACTIVE, item.id === state.activeNoteId);
            row.classList.toggle('defer-layout', index >= 32);
            const details = row.firstElementChild;
            highlightText(details.firstElementChild, item.title || '📝 제목 없음', state.searchTerm);
            updateNoteSnippet(row, details.lastElementChild, item);
        } else {
            row = createListItemElement(item, type);
            if (index >= 32) row.classList.add('defer-layout');
            fragment.appendChild(row);
        }
        rows.set(item.id, row);
    });
    listElement.replaceChildren(fragment);
    
    if (type === CONSTANTS.ITEM_TYPE.NOTE) {
        updatePinDivider(listElement, items);
    }
    return rows;
};

export const renderFolders = () => {
    const fragment = document.createDocumentFragment();
    const sectionHeaderTemplate = document.getElementById('section-header-template');
    
    const createSectionHeader = (title) => {
        const headerFragment = sectionHeaderTemplate.content.cloneNode(true);
        const li = headerFragment.querySelector('.section-header');
        li.querySelector('span').textContent = title;
        return li;
    };

    fragment.appendChild(createSectionHeader('라이브러리'));
    [CONSTANTS.VIRTUAL_FOLDERS.ALL, CONSTANTS.VIRTUAL_FOLDERS.RECENT, CONSTANTS.VIRTUAL_FOLDERS.FAVORITES]
        .forEach(folder => fragment.appendChild(createListItemElement(folder, CONSTANTS.ITEM_TYPE.FOLDER)));

    if (state.folders.length > 0) {
        fragment.appendChild(createSectionHeader('내 폴더'));
        state.folders.forEach((folder, index) => {
            // [BUG FIX & DEFENSIVE CODE]
            // folder 객체나 folder.id가 유효하지 않은 경우(null, undefined 등),
            // 렌더링을 건너뛰고 콘솔에 경고를 남겨 문제를 즉시 파악할 수 있도록 합니다.
            // 이렇게 하면 손상된 데이터 하나 때문에 전체 폴더 목록 렌더링이 실패하는 것을 방지합니다.
            if (!folder || typeof folder.id === 'undefined' || folder.id === null) {
                console.warn('Skipping rendering of an invalid folder object:', folder);
                return; // 현재 반복을 건너뛰고 다음 폴더로 넘어갑니다.
            }
            const row = createListItemElement(folder, CONSTANTS.ITEM_TYPE.FOLDER);
            if (index >= 32) row.classList.add('defer-layout');
            fragment.appendChild(row);
        });
    }
    
    fragment.appendChild(createListItemElement(CONSTANTS.VIRTUAL_FOLDERS.TRASH, CONSTANTS.ITEM_TYPE.FOLDER));

    folderList.replaceChildren(fragment);
    updateCalendarSelection();
};

// 날짜 선택 색상은 폴더 목록의 DOM을 다시 만들지 않아도 갱신할 수 있습니다.
const updateCalendarSelection = () => {
    const calendarGrid = document.getElementById('calendar-grid');
    if (calendarGrid) {
        const activeDateEl = calendarGrid.querySelector('.active-date');
        const dateStr=state.dateFilter ? toYYYYMMDD(state.dateFilter) : null;
        if (activeDateEl && activeDateEl.dataset.date===dateStr) return;
        if (activeDateEl) activeDateEl.classList.remove('active-date');
        if (dateStr) {
            const targetCell = calendarGrid.querySelector(`.date-cell[data-date="${dateStr}"]`);
            if (targetCell) targetCell.classList.add('active-date');
        }
    }
};

export let sortedNotesCache = { sourceNotes: null, searchTerm: null, sortOrder: null, result: null };
export const clearSortedNotesCache = () => { sortedNotesCache.sourceNotes = null; searchCache = null; };

export const sortTrashNotesForDisplay = (notes) =>
    [...(Array.isArray(notes) ? notes : [])].sort((a, b) => (b?.deletedAt ?? 0) - (a?.deletedAt ?? 0));

const formatDateFilterLabel = (dateInput) => {
    const dateStr = toYYYYMMDD(dateInput);
    if (!dateStr) return '선택한 날짜';

    const [year, month, day] = dateStr.split('-').map(Number);
    const localDate = new Date(year, month - 1, day);
    if (Number.isNaN(localDate.getTime())) return '선택한 날짜';

    return localDate.toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' });
};

const getPlaceholderMessage = (viewData) => {
    if (state.searchTerm) {
        if (viewData.isDateFilteredView) {
             const dateString = formatDateFilterLabel(state.dateFilter);
             return `🤷‍♂️<br>${dateString} 내에서<br>검색 결과가 없어요.`;
        }
        return '🤷‍♂️<br>검색 결과가 없어요.';
    }
    if (viewData.isDateFilteredView) {
        const dateString = formatDateFilterLabel(state.dateFilter);
        return `🤷‍♂️<br>${dateString}에 작성된 노트가 없습니다.`;
    }
    if (state.activeFolderId === CONSTANTS.VIRTUAL_FOLDERS.ALL.id && state.folders.length === 0) return '✨<br>첫 폴더를 만들고<br>생각을 기록해보세요!';
    if (viewData.canAddNote) return '✍️<br>첫 노트를 작성해보세요!';
    if (viewData.isTrashView && viewData.notes.length === 0) return '🗑️<br>휴지통이 비어있습니다.';
    if (state.activeFolderId === CONSTANTS.VIRTUAL_FOLDERS.FAVORITES.id && viewData.notes.length === 0) return '⭐<br>즐겨찾는 노트가 없습니다.';
    return '';
};

const getActiveViewData = () => {
    if (state.dateFilter) {
        const dateString = formatDateFilterLabel(state.dateFilter);
        const sourceNotes = getNotesForDate(state.dateFilter);
        return { name: `📅 ${dateString}`, notes: sourceNotes, isSortable: true, canAddNote: false, isTrashView: false, isDateFilteredView: true };
    }
    const { item: activeFolderData } = findFolder(state.activeFolderId);
    if (!activeFolderData) return { name: '📝 노트', notes: [], isSortable: false, canAddNote: false, needsFolderSelection: true };
    if (activeFolderData.isVirtual) {
        // [메이저 버그 수정] findFolder()가 계산하고 무효화까지 관리하는 캐시를 재사용합니다.
        // getNotes()를 다시 호출하면 가상 폴더를 렌더링할 때마다 전체 노트 순회/정렬이 반복되고,
        // 매번 새 배열이 생성되어 아래 정렬 캐시도 무력화됩니다.
        const virtualNotes = Array.isArray(activeFolderData.notes)
            ? activeFolderData.notes
            : activeFolderData.getNotes(state);
        return { name: activeFolderData.displayName, notes: virtualNotes, isSortable: activeFolderData.isSortable !== false, canAddNote: !!activeFolderData.canAddNote, isTrashView: activeFolderData.id === CONSTANTS.VIRTUAL_FOLDERS.TRASH.id };
    }
    return { name: `📁 ${activeFolderData.name}`, notes: activeFolderData.notes, isSortable: true, canAddNote: true, isTrashView: false };
};

// 수정일·제목 정렬로 저장한 노트 한 건만 같은 고정 그룹 안에서 움직인 경우.
// 나머지 행의 순서, 내용, 표시 상태가 모두 같은지 먼저 확인합니다.
const patchMovedActiveNote = (previous, items) => {
    const id = state.activeNoteId;
    if (!id) return false;
    const from = previous.items.findIndex(item => item.id === id);
    const to = items.findIndex(item => item.id === id);
    if (from < 0 || to < 0 || from === to || previous.items[from].isPinned !== items[to].isPinned) return false;

    let firstUnpinned = -1;
    for (let i = 0, j = 0; i < items.length; i++) {
        const note = items[i];
        if (!note.isPinned && firstUnpinned < 0) firstUnpinned = i;
        if (previous.items[i].isPinned !== note.isPinned) return false;
        if (i === to) continue;
        if (j === from) j++;
        const old = previous.items[j++];
        if (old.id !== note.id || old.title !== note.title || old.content !== note.content
            || old.type !== note.type || previous.favorites.has(note.id) !== state.favorites.has(note.id)) return false;
    }

    const hasDivider = firstUnpinned > 0;
    if (noteList.childElementCount !== items.length + Number(hasDivider)
        || noteList.querySelector('.dragging, .ripple, [contenteditable="true"]')) return false;
    const offset = hasDivider && from >= firstUnpinned ? 1 : 0;
    const source = noteList.children[from + offset];
    const target = noteList.children[to + offset];
    if (source?.dataset.id !== id || target?.dataset.id !== previous.items[to].id) return false;
    const row = createListItemElement(items[to], CONSTANTS.ITEM_TYPE.NOTE);
    if (to >= 32) row.classList.add('defer-layout');
    noteList.insertBefore(row, from < to ? target.nextSibling : target);
    source.remove();
    previous.rows.set(id, row);
    // 32번째 경계를 넘을 때 기존 행 중 한 행만 지연 레이아웃 대상이 바뀝니다.
    if (from < 32 && to >= 32) noteList.children[31 + offset].classList.remove('defer-layout');
    if (from >= 32 && to < 32) noteList.children[32 + offset].classList.add('defer-layout');
    return true;
};

// 저장소가 새 객체를 반환해도 목록 순서와 고정 구분선이 같으면 바뀐 행만 교체합니다.
// 이름 변경·드래그·포커스가 걸린 목록과 휴지통은 기존 전체 렌더링 경로를 유지합니다.
const patchSavedNoteRows = (previous, items) => {
    if (!previous || !state.isPerformingOperation || previous.items === items
        || previous.folderId !== state.activeFolderId || previous.active !== state.activeNoteId
        || previous.searchTerm !== state.searchTerm || previous.items.length !== items.length
        || state.activeFolderId === CONSTANTS.VIRTUAL_FOLDERS.TRASH.id
        || previous.renaming || state.renamingItemId || noteList.contains(document.activeElement)) return false;

    const changed = [];
    let dividerIndex = -1;
    for (let i = 0; i < items.length; i++) {
        const old = previous.items[i];
        const note = items[i];
        if (old.id !== note.id) return patchMovedActiveNote(previous, items);
        if (old.isPinned !== note.isPinned || old.type !== note.type) return false;
        if (dividerIndex < 0 && !note.isPinned) dividerIndex = i;
        if (old.title !== note.title || old.content !== note.content
            || previous.favorites.has(note.id) !== state.favorites.has(note.id)) changed.push(i);
    }

    const hasDivider = dividerIndex > 0;
    if (noteList.childElementCount !== items.length + Number(hasDivider)
        || noteList.querySelector('.dragging, .ripple, [contenteditable="true"]')) return false;
    for (const i of changed) {
        const row = noteList.children[i + (hasDivider && i >= dividerIndex ? 1 : 0)];
        if (row?.dataset.id !== items[i].id) return false;
        const replacement = createListItemElement(items[i], CONSTANTS.ITEM_TYPE.NOTE);
        if (i >= 32) replacement.classList.add('defer-layout');
        row.replaceWith(replacement);
        previous.rows.set(items[i].id, replacement);
    }
    return true;
};

// 같은 정렬 결과에서 편집을 시작하거나 선택만 바꾸면 기존 행을 그대로 둡니다.
// 새 저장본은 표시 조건을 재검사하고, 검색·이름 편집·폴더가 바뀌면 목록을 다시 구성합니다.
let lastNoteList = null;
// 키보드 탐색 중 재정렬·삭제가 끝났을 수 있어, 현재 목록에 붙어 있는 행만 반환합니다.
export const getRenderedNoteRow = id => {
    const row = lastNoteList?.rows.get(id);
    return row && row.parentElement === noteList && row.dataset.id === id ? row : null;
};

// 정렬 기준만 바뀌면 기존 행을 새 순서로 조립합니다.
// 편집·포커스·드래그 중이거나 임시 검색 행이 있으면 원래의 전체 렌더를 사용합니다.
const reorderNoteRows = (previous, items) => {
    if (!previous || previous.items.length !== items.length || previous.rows.size !== items.length
        || previous.active !== state.activeNoteId || previous.folderId !== state.activeFolderId
        || previous.favorites !== state.favorites || previous.searchTerm !== state.searchTerm
        || previous.renaming || state.renamingItemId || state.isPerformingOperation
        || noteList.contains(document.activeElement)
        || noteList.querySelector('.dragging, .drag-over-indicator, .ripple, [contenteditable="true"]')) return false;
    for (const item of items) {
        if (!getRenderedNoteRow(item.id)) return false;
    }
    const fragment = document.createDocumentFragment();
    noteList.replaceChildren();
    items.forEach((item, index) => {
        const row = previous.rows.get(item.id);
        row.classList.toggle('defer-layout', index >= 32);
        fragment.appendChild(row);
    });
    noteList.replaceChildren(fragment);
    updatePinDivider(noteList, items);
    return true;
};

export const renderNotes = () => {
    const viewData = getActiveViewData();
    
    addNoteBtn.style.display = viewData.canAddNote ? 'flex' : 'none';
    emptyTrashBtn.style.display = viewData.isTrashView && state.trash.length > 0 ? 'flex' : 'none';
    noteSortSelect.style.display = viewData.isSortable ? 'flex' : 'none';
    
    if (viewData.needsFolderSelection) {
        lastNoteList = null;
        clearSortedNotesCache();
        sortedNotesCache.result = null;
        notesPanelTitle.textContent = '📝 노트';
        noteList.innerHTML = `<p class="placeholder" style="padding:12px; font-size:14px;">👈 먼저 폴더를<br>선택해주세요.</p>`;
        return;
    }

    if (notesPanelTitle.textContent !== viewData.name) notesPanelTitle.textContent = viewData.name;
    const panelTitle = viewData.name.replace(/^[^\w\s]+/, '').trim();
    if (notesPanelTitle.title !== panelTitle) notesPanelTitle.title = panelTitle;

    const sourceNotes = viewData.notes;
    const searchOnly = lastNoteList && !viewData.isTrashView
        && sortedNotesCache.sourceNotes === sourceNotes && sortedNotesCache.searchTerm !== state.searchTerm
        && lastNoteList.items === sortedNotesCache.result && lastNoteList.folderId === state.activeFolderId
        && lastNoteList.favorites === state.favorites && !state.isPerformingOperation
        && !lastNoteList.renaming && !state.renamingItemId;
    const orderOnly = viewData.isSortable && sortedNotesCache.sourceNotes === sourceNotes
        && sortedNotesCache.searchTerm === state.searchTerm && sortedNotesCache.sortOrder !== state.noteSortOrder
        && lastNoteList?.items === sortedNotesCache.result;
    let sortedNotes;
    
    if ( sortedNotesCache.sourceNotes === sourceNotes && sortedNotesCache.searchTerm === state.searchTerm && sortedNotesCache.sortOrder === state.noteSortOrder ) {
        sortedNotes = sortedNotesCache.result;
    } else {
        // [버그 수정] 필터링 로직 최적화
        // 검색어가 있을 때만 필터링을 수행하고, 없으면 원본 노트를 그대로 사용합니다.
        const filteredNotes = filterNotesBySearch(sourceNotes, state.searchTerm);

        // 휴지통의 원본 배열(state.trash)을 렌더 단계에서 직접 정렬하면
        // 표시만 했는데도 메모리 상태 순서가 바뀝니다. 반드시 복사본만 정렬합니다.
        // 같은 검색에 글자를 더해도 일치 항목이 하나도 빠지지 않았다면 정렬도 그대로입니다.
        if (searchOnly && sortedNotesCache.sortOrder === state.noteSortOrder
            && filteredNotes.length === lastNoteList.items.length
            && state.searchTerm.toLowerCase().includes(lastNoteList.searchTerm.toLowerCase())) {
            sortedNotes = lastNoteList.items;
        }
        else if (viewData.isTrashView) sortedNotes = sortTrashNotesForDisplay(filteredNotes);
        else if (viewData.isSortable) sortedNotes = sortNotes(filteredNotes, state.noteSortOrder);
        else sortedNotes = filteredNotes;

        sortedNotesCache = { sourceNotes, searchTerm: state.searchTerm, sortOrder: state.noteSortOrder, result: sortedNotes };
    }
        
    if (viewData.isSortable && noteSortSelect.value !== state.noteSortOrder) noteSortSelect.value = state.noteSortOrder;

    // 현재 목록은 활성 노트 또는 휴지통의 최상위 항목으로 구성됩니다.
    // 휴지통 폴더마다 findNote()를 호출하면 매번 휴지통 전체를 다시 검색하므로,
    // 폴더가 많은 상태에서 선택된 노트가 삭제될 때 화면 갱신이 제곱 시간으로 느려집니다.
    const isSelectableRenderedNote = item => {
        if (!item || !item.id) return false;
        if (!viewData.isTrashView) return state.noteMap.has(item.id);
        if (item.type === CONSTANTS.ITEM_TYPE.FOLDER || Array.isArray(item.notes)) return false;
        return item.type === CONSTANTS.ITEM_TYPE.NOTE || 'title' in item || 'content' in item;
    };

    const displayedRows = lastNoteList?.items === sortedNotes ? lastNoteList.rows : null;
    const activeEditorOwnsUnsavedDraft = state.isDirty
        && state.dirtyNoteId
        && state.activeNoteId === state.dirtyNoteId;
    // 마지막 검색 일치 문구를 편집하면 자동 저장 직후 검색 결과에서 빠질 수 있습니다.
    // 입력 중인 노트만 화면에 임시로 유지하고, 검색 캐시에는 일치한 항목만 남깁니다.
    if (state.searchTerm && !viewData.isTrashView && state.activeNoteId
        && editorBoundNoteId === state.activeNoteId
        && (activeEditorOwnsUnsavedDraft || document.activeElement === noteTitleInput
            || document.activeElement === noteContentTextarea)
        && !(displayedRows ? displayedRows.has(state.activeNoteId)
            : sortedNotes.some(item => item.id === state.activeNoteId))) {
        const editedNote = sourceNotes.find(item => item.id === state.activeNoteId);
        if (editedNote) sortedNotes = [editedNote, ...sortedNotes];
    }
    // 검색에서 편집 중인 노트를 임시로 앞에 붙였으면 원래 색인으로 판정하지 않습니다.
    const activeNoteIsSelectable = !state.activeNoteId || (
        displayedRows && lastNoteList.items === sortedNotes
            ? (viewData.isTrashView
                ? displayedRows.get(state.activeNoteId)?.dataset.type === CONSTANTS.ITEM_TYPE.NOTE
                : displayedRows.has(state.activeNoteId) && state.noteMap.has(state.activeNoteId))
            : sortedNotes.some(item => item?.id === state.activeNoteId && isSelectableRenderedNote(item))
    );
    if (state.activeNoteId
        && !activeNoteIsSelectable
        && !activeEditorOwnsUnsavedDraft) {
        // 휴지통 목록에는 폴더도 섞여 있으므로 첫 '항목'이 아니라 실제 노트를 대체 선택합니다.
        // activeNoteId 보정은 setState()를 통해 즉시 재렌더를 유발하므로 현재 렌더는 여기서 중단합니다.
        const fallbackNoteId = sortedNotes.find(isSelectableRenderedNote)?.id ?? null;
        setState({ activeNoteId: fallbackNoteId });
        return;
    }
    
    if (sortedNotes.length === 0) {
        lastNoteList = null;
        noteList.replaceChildren();
        const placeholderMessage = getPlaceholderMessage(viewData);
        if (placeholderMessage) noteList.innerHTML = `<div class="placeholder">${placeholderMessage}</div>`;
    } else if (lastNoteList && lastNoteList.items === sortedNotes
        && lastNoteList.folderId === state.activeFolderId && lastNoteList.favorites === state.favorites
        && lastNoteList.searchTerm === state.searchTerm && !state.renamingItemId && !lastNoteList.renaming) {
        if (lastNoteList.active !== state.activeNoteId) {
            lastNoteList.rows.get(lastNoteList.active)?.classList.remove(CONSTANTS.CLASSES.ACTIVE);
            lastNoteList.rows.get(state.activeNoteId)?.classList.add(CONSTANTS.CLASSES.ACTIVE);
            lastNoteList.active = state.activeNoteId;
        }
    } else {
        const reused = (orderOnly && reorderNoteRows(lastNoteList, sortedNotes))
            || patchSavedNoteRows(lastNoteList, sortedNotes);
        // 포커스·이름 변경·드래그·클릭 효과가 남은 행은 원래 렌더링 경로로 처리합니다.
        const searchRows = searchOnly && !noteList.contains(document.activeElement)
            && !noteList.querySelector('.dragging, .drag-over-indicator, .ripple, [contenteditable="true"]')
            ? lastNoteList : null;
        const rows = reused ? lastNoteList.rows : renderList(noteList, sortedNotes, CONSTANTS.ITEM_TYPE.NOTE, searchRows);
        lastNoteList = {
            rows, items: sortedNotes, folderId: state.activeFolderId, active: state.activeNoteId,
            renaming: state.renamingItemId, favorites: state.favorites, searchTerm: state.searchTerm
        };
    }
};

let saveStatusTimer;
let lastSaveStatus;
export const updateSaveStatus = (status) => {
    if (!saveStatusIndicator) return;
    // 저장 상태 문구는 여기서만 바뀝니다. 편집기가 표시를 숨긴 경우에는 다시 표시합니다.
    if (status === 'dirty' && lastSaveStatus === 'dirty' && saveStatusIndicator.classList.contains('visible')) return;
    clearTimeout(saveStatusTimer);
    lastSaveStatus = status;
    saveStatusIndicator.classList.add('visible');
    if (status === 'dirty') { saveStatusIndicator.textContent = '✏️ 변경됨'; saveStatusIndicator.classList.remove('saving'); } 
    else if (status === 'saving') { saveStatusIndicator.textContent = '💾 저장 중...'; saveStatusIndicator.classList.add('saving'); } 
    else if (status === 'saved') {
        saveStatusIndicator.textContent = '✅ 저장됨';
        saveStatusIndicator.classList.remove('saving');
        saveStatusTimer = setTimeout(() => saveStatusIndicator.classList.remove('visible'), 2000);
    }
};

// [수정] 함수를 async로 변경하여 동적 임포트를 처리합니다.
export const renderEditor = async () => {
    const renderRevision = ++renderEditorRevision;
    const activeNoteIdAtStart = state.activeNoteId;
    const { item: activeNote, isInTrash } = findNote(activeNoteIdAtStart);
    // 편집 모드로 돌아가면 파싱 캐시도 폐기하므로 이전 미리보기 DOM을 보관할 이유가 없습니다.
    // 편집기 값과 선택 영역은 그대로 두고, 재진입 시 기존 정제 절차를 거칩니다.
    if ((!activeNote || !state.isMarkdownView) && noteContentView?.firstChild) {
        noteContentView.replaceChildren();
    }

    const markdownToggleBtn = document.getElementById('markdown-toggle-btn');
    if (markdownToggleBtn) {
        markdownToggleBtn.style.display = activeNote ? 'flex' : 'none';
        const toggleText=state.isMarkdownView ? '✏️' : 'Ⓜ️';
        const toggleTitle=state.isMarkdownView ? '✏️ 편집 모드로 전환' : 'Ⓜ️ 마크다운 미리보기';
        if (markdownToggleBtn.textContent!==toggleText) markdownToggleBtn.textContent=toggleText;
        if (markdownToggleBtn.title!==toggleTitle) markdownToggleBtn.title=toggleTitle;
    }

    if (!activeNote) {
        editorBoundNoteId = null;
        lastTextStatistics = null;
        lastParsedPreview = null;
        editorContainer.style.display = 'none';
        placeholderContainer.style.display = 'flex';
        const placeholderIcon = document.getElementById(CONSTANTS.EDITOR.DOM_IDS.placeholderIcon);
        if (placeholderIcon) {
            const emojis = CONSTANTS.PLACEHOLDER_EMOJIS;
            placeholderIcon.textContent = emojis[Math.floor(Math.random() * emojis.length)];
        }
        return;
    }
    
    editorContainer.style.display = 'flex';
    placeholderContainer.style.display = 'none';

    editorContainer.classList.toggle('markdown-view-mode', state.isMarkdownView);

    const isReadOnly = isInTrash;
    const initializationBlocked = window.isInitializing || window.hasInitializationFailed;
    noteTitleInput.readOnly = isReadOnly || state.isMarkdownView || state.isEditorBlockedByOperation || initializationBlocked;
    noteContentTextarea.readOnly = isReadOnly || state.isEditorBlockedByOperation || initializationBlocked;
    editorContainer.classList.toggle(CONSTANTS.CLASSES.READONLY, isReadOnly);

    // 저장 실패나 메타데이터 변경처럼 편집기와 무관한 상태 갱신도 전체 렌더를 유발합니다.
    // 포커스만 기준으로 값을 다시 쓰면, 사용자가 검색창/버튼을 누르는 순간 미저장 버퍼가 사라질 수 있습니다.
    const editorWasBoundToActiveNote = editorBoundNoteId === activeNoteIdAtStart;
    const hasProtectedDraft = editorWasBoundToActiveNote
        && state.isDirty
        && state.dirtyNoteId === activeNoteIdAtStart;
    if (!hasProtectedDraft) {
        const savedTitle = activeNote.title ?? '';
        const savedContent = activeNote.content ?? '';
        // 목록에서 이름을 저장하는 동안 읽기 전용 제목 칸에도 포커스가 갈 수 있습니다.
        // 저장본과 다른 값을 갱신하되, 줄바꿈 정규화만 다른 경우에는 커서를 유지합니다.
        if (!editorWasBoundToActiveNote || preserveUnchangedEditorTitle(savedTitle, noteTitleInput.value) !== savedTitle) {
            noteTitleInput.value = savedTitle;
        }
        if (!editorWasBoundToActiveNote || preserveUnchangedEditorContent(savedContent, noteContentTextarea.value) !== savedContent) {
            noteContentTextarea.value = savedContent;
        }
    }
    editorBoundNoteId = activeNoteIdAtStart;

    // [MAJOR BUG FIX]
    // 편집 중 저장 실패/자동 저장 지연으로 activeNote.content가 아직 오래된 값이어도,
    // 현재 편집기가 해당 노트의 미저장 버퍼를 소유하고 있으면 화면 표시와 통계는 DOM의 최신 값을 기준으로 합니다.
    const editorContentForActiveNote = hasProtectedDraft
        ? (noteContentTextarea?.value ?? activeNote.content ?? '')
        : (activeNote.content ?? '');
    
    // [수정] marked 모듈을 안전하게 불러와서 사용합니다.
    if (state.isMarkdownView) {
        const marked = await getMarkedParser();

        // 파서 로딩 중 노트/모드가 바뀌었다면 이 호출은 이미 오래된 렌더입니다.
        // 최신 렌더가 만든 DOM을 과거 결과로 덮어쓰지 않습니다.
        if (renderRevision !== renderEditorRevision
            || state.activeNoteId !== activeNoteIdAtStart
            || !state.isMarkdownView) {
            return;
        }

        // marked 로드에 성공한 경우에만 파싱을 실행합니다.
        if (marked) {
            try {
                // UTF-8 BOM은 가져온 원문/편집값에 그대로 보존하되, Markdown 파서는
                // 맨 앞 BOM을 문단 문자로 해석하므로 미리보기 입력에서만 제외합니다.
                const contentForPreview = editorContentForActiveNote.startsWith('\uFEFF')
                    ? editorContentForActiveNote.slice(1)
                    : editorContentForActiveNote;
                if (lastParsedPreview?.id === activeNoteIdAtStart
                    && lastParsedPreview.content === contentForPreview) {
                    // 접기/펼치기 요소는 기존 재렌더 시 초기화 정책을 유지합니다.
                    if (lastParsedPreview.interactiveHtml !== undefined) {
                        setSanitizedHtml(noteContentView, lastParsedPreview.interactiveHtml);
                    }
                } else {
                    lastParsedPreview = null;
                    const parsedHtml = marked.parse(contentForPreview);
                    setSanitizedHtml(noteContentView, parsedHtml);
                    // 성공한 DOM에만 재사용 표식을 붙입니다. 대화형 details를 제외하면 HTML 사본도 보관하지 않습니다.
                    if (typeof parsedHtml === 'string'
                        && contentForPreview.length <= MAX_CACHED_PREVIEW_LENGTH
                        && parsedHtml.length <= MAX_CACHED_PREVIEW_LENGTH) {
                        lastParsedPreview = {
                            id: activeNoteIdAtStart, content: contentForPreview,
                            interactiveHtml: noteContentView.querySelector('details') ? parsedHtml : undefined
                        };
                    }
                }
            } catch (error) {
                // 깊게 중첩된 Markdown은 파서에서 예외를 발생시킬 수 있습니다.
                // 이전 노트의 미리보기를 남기거나 통계 갱신까지 중단하지 않고,
                // 현재 본문을 textContent로 표시해 원문의 HTML이 실행되지 않게 합니다.
                lastParsedPreview = null;
                console.error('Markdown preview failed. Displaying the current note as plain text.', error);
                const errorMessage = document.createElement('p');
                errorMessage.className = 'markdown-preview-error';
                errorMessage.textContent = '미리보기를 표시하지 못해 원문을 표시합니다. 편집 모드에서 내용을 수정할 수 있습니다.';
                const plainTextContent = document.createElement('pre');
                plainTextContent.textContent = editorContentForActiveNote;
                noteContentView.replaceChildren(errorMessage, plainTextContent);
            }
        } else {
            // 실패 시 사용자에게 알림 (getMarkedParser 내부에서 처리)
            lastParsedPreview = null;
            noteContentView.replaceChildren();
            const errorMessage = document.createElement('p');
            errorMessage.className = 'markdown-preview-error';
            errorMessage.textContent = '미리보기 기능을 로드하는 데 실패했습니다.';
            noteContentView.appendChild(errorMessage);
        }
    } else {
        lastParsedPreview = null;
    }
    
    const { DOM_IDS } = CONSTANTS.EDITOR;
    const content = editorContentForActiveNote;
    const { charCount, wordCount, lineCount } = getTextStatistics(content);
    
    // 저장 상태 등의 알림으로 같은 편집기를 다시 그릴 때 푸터의 텍스트 노드를
    // 교체하지 않습니다. 휴지통에서는 실제 표시할 삭제일만 계산합니다.
    const setFooterText = (id, value) => {
        const el = document.getElementById(id);
        if (el.textContent !== value) el.textContent = value;
    };
    setFooterText(DOM_IDS.updatedDate, isReadOnly
        ? (activeNote.deletedAt ? `🗑️ 삭제일: ${formatDate(activeNote.deletedAt)}` : '')
        : `🕒 수정일: ${formatDate(activeNote.updatedAt)}`);
    setFooterText(DOM_IDS.createdDate, `📅 생성일: ${formatDate(activeNote.createdAt)}`);
    setFooterText(DOM_IDS.wordCount, `✍️ 단어: ${wordCount}`);
    setFooterText(DOM_IDS.charCount, `🔠 글자: ${charCount}`);
    setFooterText(DOM_IDS.lineCount, `📊 줄: ${lineCount}`);

    if (isReadOnly) {
        saveStatusIndicator.classList.remove('visible');
    } else {
        if (!state.isDirty && !saveStatusIndicator.classList.contains('saving') && saveStatusIndicator.textContent !== '✅ 저장됨') {
            saveStatusIndicator.classList.remove('visible');
        }
    }
};

// 저장 후에는 폴더 배열과 즐겨찾기 집합이 새 객체여도 표시값이 같을 수 있습니다.
// 기존 폴더 순서와 이름, 개수, 선택 상태가 모두 같고 상호 작용 중이 아닐 때만 재사용합니다.
const canReuseFolderRows = previous => {
    if (!previous || !state.isPerformingOperation || previous.renamingItemId || state.renamingItemId
        || previous.activeFolderId !== state.activeFolderId || previous.dateFilter !== state.dateFilter
        || previous.totalNoteCount !== state.totalNoteCount || previous.favorites.size !== state.favorites.size
        || previous.trash.length !== state.trash.length || previous.folders.length !== state.folders.length
        || folderList.contains(document.activeElement)) return false;
    for (let i = 0; i < state.folders.length; i++) {
        const old = previous.folders[i];
        const folder = state.folders[i];
        if (!old || !folder || old.id !== folder.id || old.name !== folder.name
            || old.displayName !== folder.displayName || old.notes?.length !== folder.notes?.length) return false;
    }
    return !folderList.querySelector('.dragging, .drag-over-indicator, .drop-target, .ripple, [contenteditable="true"]');
};

// 폴더 데이터와 드래그 가능 여부가 동일하면 선택/날짜 필터만 갱신합니다.
// 이름 편집 및 드래그 중에는 원래의 전체 렌더 경로를 유지합니다.
const patchFolderSelection = (previous, next) => {
    if (!previous || previous.folders !== next.folders || previous.trash !== next.trash
        || previous.favorites !== next.favorites || previous.totalNoteCount !== next.totalNoteCount
        || previous.renamingItemId || next.renamingItemId || state.isPerformingOperation
        || (previous.activeFolderId === CONSTANTS.VIRTUAL_FOLDERS.TRASH.id)
            !== (next.activeFolderId === CONSTANTS.VIRTUAL_FOLDERS.TRASH.id)
        || folderList.querySelector('.dragging, .drag-over-indicator, .drop-target, .ripple, [contenteditable="true"]')) return false;
    // 버튼/입력기에 포커스가 있는 경우 기존 포커스 수명과 동작을 유지합니다.
    const focused = document.activeElement;
    if (focused !== folderList && folderList.contains(focused)
        && !focused.classList.contains('item-list-entry')) return false;
    const activeRow = !next.dateFilter && next.activeFolderId
        ? folderList.querySelector(`.item-list-entry[data-id="${CSS.escape(next.activeFolderId)}"]`) : null;
    if (!next.dateFilter && next.activeFolderId && !activeRow) return false;
    const previousRow = folderList.querySelector('.item-list-entry.active');
    if (previousRow !== activeRow) {
        previousRow?.classList.remove(CONSTANTS.CLASSES.ACTIVE);
        activeRow?.classList.add(CONSTANTS.CLASSES.ACTIVE);
    }
    updateCalendarSelection();
    return true;
};

let folderInputs;
export const renderAll = async () => {
    const { folders, trash, favorites, totalNoteCount, activeFolderId, dateFilter, renamingItemId } = state;
    const inputs = { folders, trash, favorites, totalNoteCount, activeFolderId, dateFilter, renamingItemId };
    if (!folderInputs || Object.keys(inputs).some(key => inputs[key] !== folderInputs[key])) {
        if (!patchFolderSelection(folderInputs, inputs) && !canReuseFolderRows(folderInputs)) renderFolders();
        folderInputs = inputs;
    }
    renderNotes();
    await renderEditor();
};
