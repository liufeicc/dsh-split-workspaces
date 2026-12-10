/**
 * 任务分派画布的两个弹层：改卡片名称、编辑工作说明。
 *
 * 两者都由画布层托管打开状态，自己只负责输入、校验、忙碌态与错误显示。拆出来的
 * 理由与图标块相同：弹层是独立交互，不应该让画布文件继续变长。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.graph.dialogs.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.graph.dialogs.js',
  factory(require) {
    const React = require('react');
    const { useEffect, useRef, useState } = React;
    const h = React.createElement;

    /**
     * 改卡片名称的弹层。
     *
     * 卡片与左侧选择器共用同一个弹层（都由 `GraphBoard` 托管状态），所以两处点了
     * 之后看到的是**同一套**输入、校验与错误提示，不会各写一份行为还不一致。
     *
     * 交互约定：
     *   - 打开时输入框自动获得焦点并全选，直接输入就是替换旧名；
     *   - `Enter` 保存、`Escape` 取消；点遮罩取消、点面板内部不取消；
     *   - 名称只做 `trim`，空名称当场拒绝（不发请求）；
     *   - 保存中禁用按钮（连点不会发两次请求），失败时把平台给的原因原样显示在面板里，
     *     面板保持打开，用户可以改完再试。
     *
     * @param props.request - `{ sessionId, title }`：改哪个会话、当前显示名。
     * @param props.onSubmit - `(sessionId, title) => Promise<{ ok, reason? }>`。
     * @param props.onClose - 关闭弹层（取消、成功、点遮罩都走它）。
     * @param props.t / props.css / props.cx - 文案、class 表、class 拼接。
     */
    function GraphRenameDialog(props) {
      const { request, onSubmit, onClose, t, css, cx } = props;
      const [draft, setDraft] = useState(() => (typeof request.title === 'string' ? request.title : ''));
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);
      const inputRef = useRef(null);
      /** 卸载后不再写 state：成功时父组件会立刻关掉弹层。 */
      const aliveRef = useRef(true);
      useEffect(() => () => {
        aliveRef.current = false;
      }, []);

      /*
       * 打开时聚焦并全选。用 ref 而不是 `autoFocus`：测试替身没有 DOM 时
       * `autoFocus` 会变成渲染树里的一个属性，看起来「做了」但其实没验证过；
       * 这里显式调用，测试也能对着同一个入口断言。
       */
      useEffect(() => {
        const node = inputRef.current;
        if (node === null || node === undefined) return;
        if (typeof node.focus === 'function') node.focus();
        if (typeof node.select === 'function') node.select();
      }, []);

      const submit = async () => {
        if (busy) return;
        const text = typeof draft === 'string' ? draft.trim() : '';
        if (text === '') {
          setError(t('graph.renameEmpty'));
          return;
        }
        setBusy(true);
        setError(null);
        try {
          const result = await onSubmit(request.sessionId, text);
          if (result !== undefined && result !== null && result.ok === true) {
            if (aliveRef.current) onClose();
            return;
          }
          const reason = result !== undefined && result !== null && typeof result.reason === 'string'
            ? result.reason
            : '';
          if (!aliveRef.current) return;
          setError(t('graph.renameFailed') + (reason === '' ? '' : ': ' + reason));
        } catch (reason) {
          if (!aliveRef.current) return;
          const message = reason instanceof Error ? reason.message : String(reason);
          setError(t('graph.renameFailed') + (message === '' ? '' : ': ' + message));
        } finally {
          if (aliveRef.current) setBusy(false);
        }
      };

      const onKeyDown = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          if (!busy) onClose();
          return;
        }
        if (event.key === 'Enter' && event.shiftKey !== true) {
          event.preventDefault();
          void submit();
        }
      };

      return h('div', {
        key: 'rename-backdrop',
        className: css.graphRenameBackdrop,
        // 点遮罩 = 取消；保存中不给关，避免「已提交但面板没了」。
        onPointerDown: (event) => {
          event.stopPropagation();
          if (!busy) onClose();
        },
      },
        h('div', {
          key: 'rename-panel',
          className: css.graphRenamePanel,
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('graph.renameTitle'),
          onPointerDown: (event) => event.stopPropagation(),
          onClick: (event) => event.stopPropagation(),
          onKeyDown,
        },
          h('div', { key: 'title', className: css.graphRenameTitle }, t('graph.renameTitle')),
          h('div', { key: 'hint', className: css.graphRenameHint }, t('graph.renameHint')),
          h('input', {
            key: 'input',
            className: css.graphRenameInput,
            ref: inputRef,
            type: 'text',
            value: draft,
            // 与平台重命名的输入上限一致：Host 还会再归一化一次。
            maxLength: 80,
            placeholder: t('graph.renamePlaceholder'),
            disabled: busy,
            'aria-label': t('graph.renameTitle'),
            onChange: (event) => setDraft(event.target.value),
          }),
          error === null ? null : h('div', {
            key: 'error',
            className: css.graphRenameError,
            role: 'alert',
          }, error),
          h('div', { key: 'actions', className: css.graphRenameActions },
            h('button', {
              key: 'save',
              type: 'button',
              className: cx(css.button, css.primary),
              disabled: busy,
              onClick: () => { void submit(); },
            }, busy ? t('graph.renameSaving') : t('graph.renameSave')),
            h('button', {
              key: 'cancel',
              type: 'button',
              className: css.button,
              disabled: busy,
              onClick: onClose,
            }, t('graph.renameCancel')))));
    }

    /**
     * 一张卡片的「工作说明」弹层。
     *
     * 说明由 Host 持久化，并在目标会话的每次模型请求前注入；这里只负责编辑。
     * 文本为空时保存等同清空，界面会显示一条「已清空」的开发者占位消息。
     *
     * @param props - `{ request, onLoad, onSave, onClear, onClose, t, css, cx }`。
     * @returns React 元素。
     */
    function GraphWorkNoteDialog(props) {
      const { request, onLoad, onSave, onClear, onClose, t, css, cx } = props;
      const [draft, setDraft] = useState('');
      const [busy, setBusy] = useState(false);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState(null);
      const textareaRef = useRef(null);
      useEffect(() => {
        let alive = true;
        setLoading(true);
        setError(null);
        void Promise.resolve(onLoad(request.sessionId))
          .then((result) => {
            if (!alive) return;
            if (result !== undefined && result !== null && result.ok === true) {
              setDraft(typeof result.text === 'string' ? result.text : '');
            } else {
              setError(result !== undefined && result !== null && typeof result.reason === 'string'
                ? result.reason
                : t('graph.workNoteFailed'));
            }
          })
          .catch((reason) => {
            if (!alive) return;
            setError(reason instanceof Error ? reason.message : t('graph.workNoteFailed'));
          })
          .finally(() => {
            if (alive) setLoading(false);
          });
        return () => { alive = false; };
      }, [request.sessionId, onLoad, t]);
      useEffect(() => {
        const node = textareaRef.current;
        if (loading || node === null || node === undefined) return;
        if (typeof node.focus === 'function') node.focus();
      }, [loading]);
      const save = async () => {
        if (busy) return;
        const text = draft.trim();
        if (text.length > 2000) {
          setError(t('graph.workNoteTooLong'));
          return;
        }
        setBusy(true);
        setError(null);
        try {
          const result = await onSave(request.sessionId, text);
          if (result !== undefined && result !== null && result.ok === true) {
            onClose();
            return;
          }
          setError(result !== undefined && result !== null && typeof result.reason === 'string'
            ? result.reason
            : t('graph.workNoteFailed'));
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : t('graph.workNoteFailed'));
        } finally {
          setBusy(false);
        }
      };
      const clear = async () => {
        if (busy) return;
        setBusy(true);
        setError(null);
        try {
          const result = await onClear(request.sessionId);
          if (result !== undefined && result !== null && result.ok === true) {
            onClose();
            return;
          }
          setError(result !== undefined && result !== null && typeof result.reason === 'string'
            ? result.reason
            : t('graph.workNoteFailed'));
        } catch (reason) {
          setError(reason instanceof Error ? reason.message : t('graph.workNoteFailed'));
        } finally {
          setBusy(false);
        }
      };
      return h('div', {
        key: 'work-note-backdrop',
        className: css.graphRenameBackdrop,
        onPointerDown: (event) => {
          event.stopPropagation();
          if (!busy) onClose();
        },
      },
        h('div', {
          key: 'work-note-panel',
          className: cx(css.graphRenamePanel, css.graphWorkNotePanel),
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': t('graph.workNoteTitle'),
          onPointerDown: (event) => event.stopPropagation(),
          onClick: (event) => event.stopPropagation(),
        },
          h('div', { key: 'title', className: css.graphRenameTitle }, t('graph.workNoteTitle')),
          h('div', { key: 'hint', className: css.graphRenameHint }, t('graph.workNoteHint')),
          h('textarea', {
            key: 'input',
            className: cx(css.graphRenameInput, css.graphWorkNoteInput),
            ref: textareaRef,
            value: draft,
            maxLength: 2000,
            rows: 8,
            placeholder: t('graph.workNotePlaceholder'),
            disabled: busy || loading,
            'aria-label': t('graph.workNoteTitle'),
            onChange: (event) => setDraft(event.target.value),
          }),
          h('div', { key: 'count', className: css.graphWorkNoteCount },
            t('graph.workNoteCount', { count: draft.length })),
          error === null ? null : h('div', {
            key: 'error',
            className: css.graphRenameError,
            role: 'alert',
          }, error),
          h('div', { key: 'actions', className: css.graphRenameActions },
            h('button', {
              key: 'save',
              type: 'button',
              className: cx(css.button, css.primary),
              disabled: busy || loading,
              onClick: () => { void save(); },
            }, busy ? t('graph.workNoteSaving') : t('graph.workNoteSave')),
            draft.trim() === '' ? null : h('button', {
              key: 'clear',
              type: 'button',
              className: css.button,
              disabled: busy || loading,
              onClick: () => { void clear(); },
            }, t('graph.workNoteClear')),
            h('button', {
              key: 'cancel',
              type: 'button',
              className: css.button,
              disabled: busy,
              onClick: onClose,
            }, t('graph.workNoteCancel')))));
    }

    return { GraphRenameDialog, GraphWorkNoteDialog };
  },
});
