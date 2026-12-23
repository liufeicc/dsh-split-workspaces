/**
 * 目标墙的展示组件：阶段负责人行、编辑弹框、删除确认条、阶段验收块。
 *
 * 从 `client.graph.goalwall.js` 拆出来的理由：那边已经接近 800 行，而这些组件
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
     * 阶段卡片里的「负责人」行：显示多个负责人（顿号连接），点齿轮展开
     * 当前工作区会话的复选列表，勾选/取消立即回调保存。
     *
     * 纯展示组件：不持有状态，不写 Host。状态与持久化留在 GoalWall。
     *
     * @param props.phase - 阶段目标（读取 owners；兼容旧 ownerId/ownerLabel）。
     * @param props.editing - 是否展开负责人选择器。
     * @param props.ownerRows - 当前工作区可选会话。
     * @param props.onToggle - 点击齿轮：展开/收起。
     * @param props.onToggleOwner - 勾选/取消某位负责人：`(ownerId, ownerLabel) => void`。
     * @param props.t / props.css / props.cx - 文案与样式工具。
     * @returns React 元素。
     */
    function GoalPhaseOwners(props) {
      const { phase, editing, ownerRows, t, css, cx, onToggle, onToggleOwner } = props;
      const owners = phaseOwnersOf(phase);
      const names = owners.map((owner) => (owner.label !== '' ? owner.label : owner.id.slice(0, 12)));
      const choices = (ownerRows ?? []).map((row) => ({
        id: row.id,
        label: row.title === undefined || row.title === '' ? String(row.id).slice(0, 12) : row.title,
      }));
      for (const owner of owners) {
        if (!choices.some((row) => row.id === owner.id)) {
          choices.push({ id: owner.id, label: owner.label !== '' ? owner.label : owner.id.slice(0, 12) });
        }
      }
      return h('div', { className: css.goalOwnerRow },
        h('span', { key: 'label', className: css.goalOwnerLabel }, t('graph.goals.ownerLabel')),
        editing
          ? h('div', { key: 'pick', className: css.goalOwnerOptions, title: t('graph.goals.ownerHint') },
              choices.length === 0
                ? h('span', { key: 'empty', className: css.goalOwnerEmpty }, t('graph.goals.ownerNoSessions'))
                : choices.map((row) => h('label', {
                    key: row.id,
                    className: css.goalOwnerOption,
                    title: row.label,
                  },
                    h('input', {
                      type: 'checkbox',
                      checked: owners.some((owner) => owner.id === row.id),
                      onChange: () => onToggleOwner(row.id, row.label),
                    }),
                    h('span', { key: 'label', className: css.goalOwnerOptionLabel }, row.label))))
          : h('span', {
              key: 'name',
              className: cx(css.goalOwnerName, owners.length === 0 ? css.goalPlaceholder : null),
              title: names.length === 0 ? undefined : names.join('、'),
            }, owners.length === 0 ? t('graph.goals.ownerNone') : names.join('、')),
        h('button', {
          key: 'edit',
          type: 'button',
          className: cx(css.goalOwnerEdit, editing ? css.goalOwnerEditActive : null),
          title: t('graph.goals.ownerHint'),
          'aria-label': t('graph.goals.ownerLabel'),
          onClick: onToggle,
        }));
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
     * 读取一个阶段的负责人列表。
     *
     * 新数据是 `owners: [{ id, label }]`；旧数据/旧 Host 可能只有单个
     * `ownerId`/`ownerLabel`，这里统一成数组，界面和切换逻辑只认一种形状。
     *
     * @param phase - 阶段目标。
     * @returns `[{ id, label }]`；没有负责人时为空数组。
     */
    function phaseOwnersOf(phase) {
      if (Array.isArray(phase?.owners)) {
        return phase.owners
          .filter((owner) => owner !== null && typeof owner === 'object'
            && typeof owner.id === 'string' && owner.id !== '')
          .map((owner) => ({ id: owner.id, label: typeof owner.label === 'string' ? owner.label : '' }));
      }
      if (typeof phase?.ownerId === 'string' && phase.ownerId !== '') {
        return [{ id: phase.ownerId, label: typeof phase.ownerLabel === 'string' ? phase.ownerLabel : '' }];
      }
      return [];
    }

    /**
     * 切换某个阶段的一位负责人（选中则加入，已选中则移除），返回一棵新树。
     *
     * 纯函数：不修改入参；一次只切换一个人。写入时顺手去掉旧的单负责人字段，
     * 避免 Host 的旧格式兼容规则把新 `owners` 数组盖掉。
     *
     * @param tree - 目标树。
     * @param phaseId - 阶段 id。
     * @param ownerId - 要切换的会话 id。
     * @param ownerLabel - 会话标题。
     * @param now - 更新时间。
     * @returns 新的目标树。
     */
    function withPhaseOwnerToggled(tree, phaseId, ownerId, ownerLabel, now) {
      const id = typeof ownerId === 'string' ? ownerId.trim() : '';
      if (id === '') return tree;
      return {
        ...tree,
        phases: (tree.phases ?? []).map((phase) => {
          if (phase.id !== phaseId) return phase;
          const current = phaseOwnersOf(phase);
          const selected = current.some((owner) => owner.id === id);
          const owners = selected
            ? current.filter((owner) => owner.id !== id)
            : [...current, { id, label: typeof ownerLabel === 'string' ? ownerLabel.slice(0, 120) : '' }];
          const next = { ...phase, owners, updatedAt: now };
          delete next.ownerId;
          delete next.ownerLabel;
          return next;
        }),
      };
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

    return {
      GoalEditor,
      DeleteConfirm,
      GoalAcceptance,
      GoalPhaseOwners,
      withAcceptanceText,
      withAcceptanceOwner,
      phaseOwnersOf,
      withPhaseOwnerToggled,
    };
  },
});
