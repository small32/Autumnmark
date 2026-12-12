import type { Grammar } from 'prismjs';

const flowchart: Grammar = {
    'label': {
        pattern: /(^[^=\r\n]+=>[^\s:|]+:[ \t]*)[^ \t\r\n|][^\r\n|]*/m,
        lookbehind: true,
        alias: 'string',
    },
    'keyword': {
        pattern: /(=>[ \t]*)(?:start|end|operation|inputoutput|input|output|subroutine|condition|parallel)\b/,
        lookbehind: true,
    },
    'branch': {
        pattern: /([,(][ \t]*)(?:yes|no|true|false|path[123]|left|right|top|bottom)(?=[ \t]*[,)]|$)/,
        lookbehind: true,
        alias: 'boolean',
    },
    'flow-state': {
        pattern: /(\|)[\w-]+/,
        lookbehind: true,
        alias: 'symbol',
    },
    'operator': /=>|->/,
    'punctuation': /[():,|]/,
};

export default flowchart;
