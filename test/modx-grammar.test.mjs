import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compile } from 'monaco-editor/editor/standalone/common/monarch/monarchCompile.js';
import { MonarchTokenizer } from 'monaco-editor/editor/standalone/common/monarch/monarchLexer.js';

async function loadGrammar() {
    const source = fs.readFileSync(new URL('../_build/assets/js/modx/modx.js', import.meta.url), 'utf8')
        .replace(/^import \* as monaco from .*$/m, 'const monaco = { languages: { IndentAction: { IndentOutdent: 2, Indent: 1 } } };')
        .replace(/export\s*\{[\s\S]*?\};?\s*$/, 'export { conf, language };');
    return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
}

const grammar = await loadGrammar();
const lexer = compile('modx', {
    ...grammar.language,
    brackets: grammar.conf.brackets.map(([open, close]) => ({ open, close, token: 'delimiter' }))
});
const tokenizer = new MonarchTokenizer(
    {
        getLanguageIdByLanguageName: () => undefined,
        getLanguageIdByMimeType: () => undefined,
        isRegisteredLanguageId: () => false,
        requestBasicLanguageFeatures: () => {},
        languageIdCodec: { encodeLanguageId: () => 0 }
    },
    { getColorTheme: () => ({ tokenTheme: { match: () => 0 } }) },
    'modx',
    lexer,
    {
        getValue: () => 1000000,
        onDidChangeConfiguration: () => ({ dispose() {} })
    }
);

function tokenizeLines(lines) {
    let state = tokenizer.getInitialState();
    return lines.map((line) => {
        const result = tokenizer.tokenize(line, false, state);
        state = result.endState;
        const tokens = result.tokens.map((token, index) => {
            const end = index + 1 < result.tokens.length ? result.tokens[index + 1].offset : line.length;
            return { text: line.slice(token.offset, end), type: token.type };
        });
        return {
            line,
            tokens,
            state: state.stack.state,
            depth: state.stack.depth
        };
    });
}

test('wordPattern matches normal words and decimal numbers', () => {
    assert.ok(grammar.conf.wordPattern instanceof RegExp);
    assert.deepEqual('foo'.match(grammar.conf.wordPattern), ['foo']);
    assert.deepEqual('"foo"'.match(grammar.conf.wordPattern), ['foo']);
    assert.deepEqual('hello world'.match(grammar.conf.wordPattern), ['hello', 'world']);
    assert.deepEqual('1.5'.match(grammar.conf.wordPattern), ['1.5']);
});

test('MODX modifiers, property sets, and boolean params do not leak attribute state', () => {
    const constructs = [
        '[[*pagetitle:ucase]]',
        '[[*content:nl2br]]',
        '[[*id:stripTags]]',
        '[[$chunk@Props]]',
        '[[~id@PropertySet]]',
        '[[snippet@Props]]',
        '[[snippet? &debug]]',
        '[[*id:is=`1`:and:is=`2`]]',
        '[[*id:default = `x`]]'
    ];

    for (const construct of constructs) {
        const [tagLine, nextLine] = tokenizeLines([construct, 'after line']);
        assert.equal(tagLine.state, 'root', construct);
        assert.equal(tagLine.depth, 1, construct);
        assert.equal(nextLine.state, 'root', construct);
        assert.equal(nextLine.depth, 1, construct);
        assert.ok(nextLine.tokens.every((token) => !token.type.startsWith('attribute.')), construct);
    }

    const [chained] = tokenizeLines(['[[*id:is=`1`:and:is=`2`]]']);
    const names = chained.tokens
        .filter((token) => token.type === 'attribute.name.html')
        .map((token) => token.text);
    assert.deepEqual(names, ['is', 'and', 'is']);
});

test('backticks delimit values while carets remain timing syntax', () => {
    const [valueLine, nextLine] = tokenizeLines(['[[*x:default=`2^3`]]', 'next line']);
    assert.equal(valueLine.state, 'root');
    assert.equal(valueLine.depth, 1);
    assert.equal(nextLine.state, 'root');
    assert.equal(nextLine.depth, 1);
    assert.ok(valueLine.tokens.some((token) => token.type.startsWith('attribute.value') && token.text.includes('2^3')));

    const [timingLine, afterTiming] = tokenizeLines(['[^q^]', 'next line']);
    assert.equal(timingLine.state, 'root');
    assert.equal(timingLine.depth, 1);
    assert.equal(afterTiming.state, 'root');
    assert.ok(timingLine.tokens.some((token) => token.text.includes('q')));
    assert.ok(timingLine.tokens.some((token) => token.type.startsWith('delimiter') && token.text.includes('^')));
});

test('link tags using ~ work at root and with nested tags', () => {
    for (const construct of ['[[~123]]', '[[!~id]]', '[[~[[*id]]]]']) {
        const [tagLine, nextLine] = tokenizeLines([construct, 'after line']);
        assert.equal(tagLine.state, 'root', construct);
        assert.equal(tagLine.depth, 1, construct);
        assert.equal(nextLine.state, 'root', construct);
        assert.ok(tagLine.tokens.some((token) => token.type.startsWith('delimiter') && token.text.includes('~')), construct);
    }

    const [nested] = tokenizeLines(['[[~[[*id]]]]']);
    assert.ok(nested.tokens.some((token) => token.text === 'id' && token.type === 'tag.html'));
});

test('link tags work inside values and comments without leaking state', () => {
    const [valueLine, valueNext] = tokenizeLines(['[[*x:default=`[[~123]]`]]', 'next line']);
    assert.equal(valueLine.state, 'root');
    assert.equal(valueLine.depth, 1);
    assert.equal(valueNext.state, 'root');
    assert.ok(valueLine.tokens.some((token) => token.type.startsWith('delimiter') && token.text.includes('~')));
    assert.ok(valueLine.tokens.some((token) => token.text === '123' && token.type.startsWith('attribute.name')));

    const [openComment] = tokenizeLines(['[[- [[~123]]']);
    assert.equal(openComment.state, 'modxComment');
    assert.equal(openComment.depth, 2);
    assert.ok(openComment.tokens.some((token) => token.text === '123' && token.type.startsWith('comment')));

    const [closedComment, commentNext] = tokenizeLines(['[[- [[~123]] ]]', 'next line']);
    assert.equal(closedComment.state, 'root');
    assert.equal(closedComment.depth, 1);
    assert.equal(commentNext.state, 'root');
    assert.ok(closedComment.tokens.some((token) => token.text === '123' && token.type.startsWith('comment')));

    const [nestedComment, nestedNext] = tokenizeLines(['[[-[[~[[*id]]]]]]', 'next line']);
    assert.equal(nestedComment.state, 'root');
    assert.equal(nestedComment.depth, 1);
    assert.equal(nestedNext.state, 'root');
    assert.ok(nestedComment.tokens.some((token) => token.text === 'id' && token.type.startsWith('comment')));
});

test('timing tags inside comments do not push an extra comment state', () => {
    const [openComment, closeComment, nextLine] = tokenizeLines(['[[- [^q^]', ']]', 'next line']);
    assert.equal(openComment.state, 'modxComment');
    assert.equal(openComment.depth, 2);
    assert.equal(closeComment.state, 'root');
    assert.equal(closeComment.depth, 1);
    assert.equal(nextLine.state, 'root');
});
