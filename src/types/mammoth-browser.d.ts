declare module 'mammoth/mammoth.browser' {
  interface MammothBrowserResult {
    value: string;
    messages: Array<{ type: string; message: string }>;
  }
  interface MammothBrowser {
    convertToHtml: (input: { arrayBuffer: ArrayBuffer }) => Promise<MammothBrowserResult>;
    extractRawText: (input: { arrayBuffer: ArrayBuffer }) => Promise<MammothBrowserResult>;
  }
  const mammoth: MammothBrowser;
  export default mammoth;
}
