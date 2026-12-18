/**
 * 目标墙的展示组件：编辑弹框、删除确认条、阶段验收块。
 *
 * 从 `client.graph.goalwall.js` 拆出来的理由：那边已经接近 800 行，而这三个组件
 * 都是「只负责显示与回调、不持有持久化逻辑」的独立交互，拆开后目标墙组件只留
 * 数据与状态流转，改一处不用翻过整块渲染代码。
 *
 * 依赖由 GoalWall 在渲染时作为 props 传入：`t` / `css` / `cx` 与各个回调。
 * 加载方式：入口 `client.js` 通过 `require.async('./client.graph.goalwall.parts.js')` 取得本块；
 * 包内代码块之间不能互相 require，所以由入口把本块传给 `createGoalWall()`。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.graph.goalwall.parts.js',
  factory(require) {
    const React = require('react');
    const { useEffect, useRef, useState } = React;
    const h = React.createElement;

    /**
     * 弹框要挂到 `document.body` 才能突破祖先的 stacking context。
     *
     * 取不到 `react-dom` 时退化成原处渲染：宁可弹框可能被窗格压住，
     * 也不能因为一个可选依赖缺失让整个视图崩掉（真崩过一次，整页黑屏）。
     */
    const portal = (() => {
      try {
        const dom = require('react-dom');
        return dom !== null && dom !== undefined && typeof dom.createPortal === 'function'
          ? dom.createPortal
          : null;
      } catch {
        return null;
      }
    })();

    /** 总目标/阶段目标/验收的大编辑弹框：fixed 居中，Esc 取消，Ctrl/Cmd+Enter 保存。 */
    function GoalEditor(props) {
      const { title, value, placeholder, onSave, onCancel, t, css, allowEmpty } = props;
      const [draft, setDraft] = useState(value);
      const ref = useRef(null);
      useEffect(() => {
        const node = ref.current;
        if (node !== null && node !== undefined && typeof node.focus === 'function') {
          node.focus();
          /* 光标放到末尾：用户多半是接着写，不是从头改。 */
          const end = node.value.length;
          if (typeof node.setSelectionRange === 'function') node.setSelectionRange(end, end);
        }
      }, []);
      /*
       * 原文非空时不允许保存空草稿；删除走二次确认，不靠清空。
       * 验收例外：验收是阶段的附加字段，清空只表示「暂未填写验收」，
       * 不会连累阶段本身，所以允许保存空值。
       */
      const empty = draft.trim() === '';
      const blocksEmpty = allowEmpty !== true && empty && String(value ?? '').trim() !== '';
      const save = () => {
        if (blocksEmpty) return;
        onSave(empty ? '' : draft.trim());
      };
      /* 必须挂到 body：右栏祖先的 transform 会造 stacking context，fixed/z-index 会失效。 */
      const mask = h('div', {
        className: css.goalEditorMask,
        role: 'presentation',
        onMouseDown: (event) => { if (event.target === event.currentTarget) onCancel(); },
      },
        h('div', { className: css.goalEditor, role: 'dialog', 'aria-modal': 'true' },
          h('div', { key: 'title', className: css.goalEditorTitle }, title),
          /*
           * 编辑区只放纯文本源码，不做 Markdown 预览：
           * 写的时候要看的是结构和缩进，预览留到卡片上呈现。
           */
          h('textarea', {
            key: 'input',
            ref,
            className: css.goalEditorInput,
            value: draft,
            placeholder,
            spellCheck: false,
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                onCancel();
              } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                save();
              }
            },
          }),
          h('div', { key: 'actions', className: css.goalEditorActions },
            h('span', { key: 'hint', className: css.goalEditorHint }, t('graph.goals.editorHint')),
            h('button', {
              key: 'cancel',
              type: 'button',
              className: css.goalEditorCancel,
              onClick: onCancel,
            }, t('graph.goals.cancel')),
            h('button', {
              key: 'save',
              type: 'button',
              className: css.goalEditorSave,
              disabled: blocksEmpty,
              title: blocksEmpty ? t('graph.goals.emptyBlocked') : undefined,
              onClick: save,
            }, t('graph.goals.save')))));
      return portal === null ? mask : portal(mask, document.body);
    }

    /** 内联删除确认条：贴在待删项下面，不走 portal，避免被窗格 overflow 裁掉。 */
    function DeleteConfirm(props) {
      const { onConfirm, onCancel, t, css } = props;
      return h('div', { className: css.goalConfirm, role: 'alertdialog' },
        h('span', { key: 'text', className: css.goalConfirmText }, t('graph.goals.confirmDelete')),
        h('span', { key: 'actions', className: css.goalConfirmActions },
          h('button', {
            key: 'yes',
            type: 'button',
            className: css.goalConfirmYes,
            onClick: onConfirm,
          }, t('graph.goals.deleteYes')),
          h('button', {
            key: 'no',
            type: 'button',
            className: css.goalConfirmNo,
            onClick: onCancel,
          }, t('graph.goals.deleteNo'))));
    }

    /**
     * 阶段卡片里的「验收」块：验收正文一行 + 验收负责人一行。
     *
     * 纯展示组件：不持有状态，不写 Host。状态（是否展开下拉、打开哪个编辑框）
     * 与持久化都留在 GoalWall，回调通过 props 传入。
     *
     * @param props.acceptance - `{ text, ownerId, ownerLabel }`；文本为空表示未填写。
     * @param props.summary - 已剥掉 Markdown 的首行摘要（正文非空时使用）。
     * @param props.editing - 是否展开验收负责人下拉。
     * @param props.ownerRows - 当前工作区可选会话。
     * @param props.onEditText - 点击验收正文：打开大编辑弹框。
     * @param props.onToggleOwner - 点击三点按钮：展开/收起负责人下拉。
     * @param props.onPickOwner - 选中负责人：`(ownerId, ownerLabel) => void`。
     * @param props.t / props.css / props.cx - 文案与样式工具。
     * @returns React 元素。
     */
    function GoalAcceptance(props) {
      const { acceptance, summary, editing, ownerRows, t, css, cx, onEditText, onToggleOwner, onPickOwner } = props;
      const text = typeof acceptance?.text === 'string' ? acceptance.text : '';
      const ownerId = typeof acceptance?.ownerId === 'string' ? acceptance.ownerId : '';
      const ownerLabel = typeof acceptance?.ownerLabel === 'string' ? acceptance.ownerLabel : '';
      const ownerName = ownerId === '' ? '' : (ownerLabel !== '' ? ownerLabel : String(ownerId).slice(0, 12));
      return h('div', { className: css.goalAcceptBlock },
        h('div', { key: 'text-row', className: css.goalAcceptRow },
          h('span', { key: 'label', className: css.goalAcceptLabel }, t('graph.goals.acceptanceLabel')),
          h('button', {
            key: 'text',
            type: 'button',
            className: cx(css.goalAcceptText, text === '' ? css.goalPlaceholder : null),
            title: text === '' ? t('graph.goals.acceptancePlaceholder') : text,
            onClick: onEditText,
          }, text === '' ? t('graph.goals.acceptancePlaceholder') : summary)),
        h('div', { key: 'owner', className: css.goalAcceptOwnerRow },
          h('span', { key: 'label', className: css.goalOwnerLabel }, t('graph.goals.acceptanceOwnerLabel')),
          editing
            ? h('select', {
                key: 'pick',
                className: css.goalOwnerSelect,
                value: ownerId,
                title: t('graph.goals.acceptanceOwnerHint'),
                autoFocus: true,
                /* 选完由 GoalWall 收起，回到「名字 + 三点」的常态。 */
                onChange: (event) => {
                  const id = event.target.value;
                  const row = (ownerRows ?? []).find((item) => item.id === id);
                  onPickOwner(id, row?.title ?? '');
                },
              },
                h('option', { key: 'none', value: '' }, t('graph.goals.ownerNone')),
                (ownerRows ?? []).map((row) => h('option', {
                  key: row.id,
                  value: row.id,
                }, row.title === undefined || row.title === '' ? row.id.slice(0, 12) : row.title)))
            : h('span', {
                key: 'name',
                className: cx(css.goalOwnerName, ownerId === '' ? css.goalPlaceholder : null),
                title: ownerLabel !== '' ? ownerLabel : undefined,
              }, ownerName === '' ? t('graph.goals.ownerNone') : ownerName),
          h('button', {
            key: 'edit',
            type: 'button',
            className: cx(css.goalOwnerEdit, editing ? css.goalOwnerEditActive : null),
            title: t('graph.goals.acceptanceOwnerHint'),
            'aria-label': t('graph.goals.acceptanceOwnerLabel'),
            onClick: onToggleOwner,
          })));
    }

    /**
     * 改某个阶段的验收正文，返回一棵新树（不修改入参）。
     *
     * 纯函数：只做不可变更新，落盘与并发校验仍由 GoalWall 的 persist 统一负责。
     * 验收负责人保留；验收允许空文本（清空 = 暂未填写）。
     *
     * @param tree - 目标树。
     * @param phaseId - 阶段 id。
     * @param text - 新的验收正文（已 trim）。
     * @param now - 更新时间。
     * @returns 新的目标树。
     */
    function withAcceptanceText(tree, phaseId, text, now) {
      return {
        ...tree,
        phases: (tree.phases ?? []).map((phase) => (phase.id === phaseId
          ? {
              ...phase,
              acceptance: {
                text,
                ownerId: phase.acceptance?.ownerId ?? '',
                ownerLabel: phase.acceptance?.ownerLabel ?? '',
                updatedAt: now,
              },
            }
          : phase)),
      };
    }

    /**
     * 改某个阶段的验收负责人，返回一棵新树（不修改入参）。
     *
     * @param tree - 目标树。
     * @param phaseId - 阶段 id。
     * @param ownerId - 会话 id；空串表示清除。
     * @param ownerLabel - 会话标题。
     * @param now - 更新时间。
     * @returns 新的目标树。
     */
    function withAcceptanceOwner(tree, phaseId, ownerId, ownerLabel, now) {
      return {
        ...tree,
        phases: (tree.phases ?? []).map((phase) => (phase.id === phaseId
          ? {
              ...phase,
              acceptance: {
                text: phase.acceptance?.text ?? '',
                ownerId,
                ownerLabel,
                updatedAt: now,
              },
            }
          : phase)),
      };
    }

    return { GoalEditor, DeleteConfirm, GoalAcceptance, withAcceptanceText, withAcceptanceOwner };
  },
});
