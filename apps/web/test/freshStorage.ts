// Test files in one browser session run one after another in the same page, so they share the
// origin's storage. Persisted stores, such as the right panel's, load from it at import, so each
// file starts with it empty. This file imports nothing, so it runs before any module a test file
// loads, and it comes first in the setup files.
window.localStorage.clear();
window.sessionStorage.clear();
