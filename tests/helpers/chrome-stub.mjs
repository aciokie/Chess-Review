// browser-compat.js captures `chrome` the moment it is imported, and engine/uci.js pulls it in
// transitively (preview-analysis → uci → browser-compat). Any test that needs a chrome global must
// therefore have it in place BEFORE the first module under test loads — so this helper is imported
// first by such tests, and they MUTATE this object instead of replacing globalThis.chrome.
export const chromeStub = {
  tabs: {
    get: async () => null,
    sendMessage: async () => null,
    query: async () => [],
    reload: async () => {},
    onUpdated: {addListener() {}, removeListener() {}},
    onRemoved: {addListener() {}, removeListener() {}},
  },
  storage: {
    local: {get: async () => ({}), set: async () => {}, remove: async () => {}},
    onChanged: {addListener() {}},
  },
  runtime: {
    getURL: (path) => path,
    onMessage: {addListener() {}},
    sendMessage: async () => null,
    getContexts: async () => [],
    lastError: null,
  },
  commands: {update: async () => {}},
  action: {setBadgeText() {}, setBadgeBackgroundColor() {}, setTitle: async () => {}},
};

globalThis.chrome ??= chromeStub;
