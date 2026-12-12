/**
 * 极简 Markdown 渲染：给目标墙的总目标 / 阶段目标正文用。
 *
 * 只支持最常用的一小撮语法（标题、列表、引用、代码块、分割线、段落，
 * 行内粗体/斜体/代码/链接）。目标是「写清楚要做什么」，不需要表格、图片
 * 这些，也不值得为它拉一个几十 KB 的 Markdown 库进客户端包。遇到不认识的
 * 语法会原样当段落显示，不会丢字。
 *
 * 加载方式：入口 `client.js` 用 `require.async('./client.graph.markdown.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.graph.markdown.js',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /**
     * 把一行里的行内标记拆成 React 节点：粗体、斜体、代码、链接。
     *
     * 不引 Markdown 库：右栏里的一段说明不需要完整方言，不值得拉几十 KB 依赖。
     *
     * @param text - 单行文本。
     * @param css - class 名。
     * @param seed - React key 前缀。
     * @returns 节点数组。
     */
    function inlineMarkdown(text, css, seed) {
      const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\)|\*[^*]+\*)/g;
      const output = [];
      let cursor = 0;
      let match;
      let index = 0;
      while ((match = pattern.exec(text)) !== null) {
        if (match.index > cursor) output.push(text.slice(cursor, match.index));
        const token = match[0];
        const key = seed + '-' + index;
        if (token.startsWith('**')) {
          output.push(h('strong', { key }, token.slice(2, -2)));
        } else if (token.startsWith('`')) {
          output.push(h('code', { key, className: css.mdCode }, token.slice(1, -1)));
        } else if (token.startsWith('[')) {
          const link = /\[([^\]]+)\]\(([^)]+)\)/.exec(token);
          output.push(h('a', {
            key,
            className: css.mdLink,
            href: link[2],
            target: '_blank',
            rel: 'noreferrer noopener',
          }, link[1]));
        } else {
          output.push(h('em', { key }, token.slice(1, -1)));
        }
        cursor = match.index + token.length;
        index += 1;
      }
      if (cursor < text.length) output.push(text.slice(cursor));
      return output;
    }

    /**
     * 渲染一段 Markdown。
     *
     * 支持标题、有序/无序列表、引用、代码块、分割线、段落；不认识的语法
     * 原样当段落显示，不会丢字。
     *
     * @param text - Markdown 源文本。
     * @param css - class 名。
     * @returns 节点数组。
     */
    function renderMarkdown(text, css) {
      const lines = String(text ?? '').split('\n');
      const blocks = [];
      let cursor = 0;
      let seed = 0;
      const next = () => 'md' + String(seed += 1);

      while (cursor < lines.length) {
        const line = lines[cursor];

        /* 代码块：保留原样，不再解析行内标记。 */
        if (/^\s*```/.test(line)) {
          const body = [];
          cursor += 1;
          while (cursor < lines.length && !/^\s*```/.test(lines[cursor])) {
            body.push(lines[cursor]);
            cursor += 1;
          }
          cursor += 1;
          blocks.push(h('pre', { key: next(), className: css.mdPre },
            h('code', { key: 'code' }, body.join('\n'))));
          continue;
        }

        const heading = /^(#{1,4})\s+(.*)$/.exec(line);
        if (heading) {
          blocks.push(h('div', {
            key: next(),
            className: css.mdHeading,
            'data-level': String(heading[1].length),
          }, inlineMarkdown(heading[2], css, next())));
          cursor += 1;
          continue;
        }

        if (/^\s*[-*]\s+/.test(line)) {
          const items = [];
          while (cursor < lines.length && /^\s*[-*]\s+/.test(lines[cursor])) {
            const body = lines[cursor].replace(/^\s*[-*]\s+/, '');
            items.push(h('li', { key: next() }, inlineMarkdown(body, css, next())));
            cursor += 1;
          }
          blocks.push(h('ul', { key: next(), className: css.mdList }, items));
          continue;
        }

        if (/^\s*\d+\.\s+/.test(line)) {
          const items = [];
          while (cursor < lines.length && /^\s*\d+\.\s+/.test(lines[cursor])) {
            const body = lines[cursor].replace(/^\s*\d+\.\s+/, '');
            items.push(h('li', { key: next() }, inlineMarkdown(body, css, next())));
            cursor += 1;
          }
          blocks.push(h('ol', { key: next(), className: css.mdList }, items));
          continue;
        }

        if (/^\s*>\s?/.test(line)) {
          const body = [];
          while (cursor < lines.length && /^\s*>\s?/.test(lines[cursor])) {
            body.push(lines[cursor].replace(/^\s*>\s?/, ''));
            cursor += 1;
          }
          blocks.push(h('blockquote', { key: next(), className: css.mdQuote },
            inlineMarkdown(body.join(' '), css, next())));
          continue;
        }

        if (/^\s*(---|\*\*\*)\s*$/.test(line)) {
          blocks.push(h('hr', { key: next(), className: css.mdHr }));
          cursor += 1;
          continue;
        }

        if (line.trim() === '') {
          cursor += 1;
          continue;
        }

        /* 段落：把连续的非空、非块级行合并成一段。 */
        const body = [];
        while (cursor < lines.length
          && lines[cursor].trim() !== ''
          && !/^(#{1,4}\s|\s*>\s?|\s*[-*]\s|\s*\d+\.\s|\s*```)/.test(lines[cursor])) {
          body.push(lines[cursor]);
          cursor += 1;
        }
        blocks.push(h('p', { key: next(), className: css.mdParagraph },
          inlineMarkdown(body.join(' '), css, next())));
      }
      return blocks;
    }

    /**
     * 取第一行做标题摘要：去掉 `#` 前缀和行内标记，太长时截断。
     *
     * @param text - Markdown 源文本。
     * @returns 单行摘要。
     */
    function firstLineOf(text) {
      const line = String(text ?? '').split('\n').find((row) => row.trim() !== '') ?? '';
      const plain = line
        .replace(/^#{1,4}\s+/, '')
        .replace(/\*\*(.+?)\*\*/g, '$1')
        .replace(/\*(.+?)\*/g, '$1')
        .replace(/`(.+?)`/g, '$1')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .trim();
      return plain.length > 120 ? plain.slice(0, 120) + '…' : plain;
    }
    return { renderMarkdown, firstLineOf };
  },
});
