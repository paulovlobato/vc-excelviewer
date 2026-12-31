import { test, expect } from "bun:test";
import { host } from "./vscode";

test('text saved from a file cannot end the page script', async function() {
    const { URI } = await import('vscode-uri');
    host.settings = { separator: ',', quoteMark: '"' };
    const uri = URI.file('/a.csv');
    const saved = { filterModel: { A: { checkedValues: ['</script><script>alert(1)</script>'] } } };
    const context = { extensionUri: URI.file('/ext'), workspaceState: { get: () => saved, update() { } } } as any;
    for (const file of ['../src/csvDocumentView', '../src/excelDocumentView']) {
        const View = (await import(file)).default;
        const view = new View(context, uri);
        view.languageId = 'csv';
        view._panel = { webview: { cspSource: 'x' } };
        view._previewUri = uri;
        const html = view.getHtml();
        expect(html).not.toContain('<script>alert(1)');
        const json = /function getOptions\(\) \{\s*return (.*);\s*\}/.exec(html)![1];
        expect(new Function('return ' + json)().state).toEqual(saved);
    }
});
