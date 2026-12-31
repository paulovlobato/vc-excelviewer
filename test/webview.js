// Loads the webview scripts under out/ exactly as they ship. They are plain
// browser scripts with no exports, so each one runs in its own VM context and
// its top-level functions are read from that context.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const out = path.join(__dirname, '..', 'out');

export function loadWebviewScript(file, globals = {}) {
    const context = vm.createContext({ console, setTimeout, clearTimeout, ...globals });
    vm.runInContext(fs.readFileSync(path.join(out, file), 'utf8'), context, { filename: file });
    return context;
}
