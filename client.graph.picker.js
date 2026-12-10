/**
 * 任务分派画布左侧的二级会话选择器。
 *
 * 第一级是工作区（默认全部折叠，一行一个），点开后才列出该工作区的会话；会话以
 * 卡片形式展示，可以拖到右侧画布，也可以点一下加入。已经加入画布的会话不会留在
 * 这里（由画布层算好 `groups` 传进来），所以列表永远只包含「还能加进去的」。
 *
 * 图标通过 `props.icons` 注入：本块不自己复制一份 svg，也不 require 图标块
 * （DSH 的包内代码块之间不能互相 require）。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.graph.picker.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.graph.picker.js',
  factory(require) {
    const React = require('react');
    const { memo, useCallback, useEffect, useMemo, useRef, useState } = React;
    const h = React.createElement;

    /**
     * 左侧的二级会话选择器。
     *
     * 第一级是工作区（默认**全部折叠**，一行一个），点开后才列出该工作区的会话；
     * 会话以**卡片**形式展示，可以拖到右侧画布，也可以点一下加入。已经加入画布的
     * 会话不会留在这里（见 `client.view.js` 的 `pickerGroups`），所以列表永远只
     * 包含「还能加进去的」，不需要额外的状态标记。
     *
     * 每个工作区行右侧有两个入口：
     *   - **创建会话**：在本工作区里建一条普通会话（已有空白会话时复用）；
     *   - **创建员工**：建一条新的空白会话并登记成派单目标。
     * 两张新卡片都会出现在该工作区下面，所以创建前先把组展开。
     *
     * 每张会话卡片右上角都有删除按钮：普通会话、空白会话、员工目标走同一套确认框，
     * 目标删除后由 `client.js` 的 `onDeleted` 顺手清掉目标记录与牵涉的箭头。
     *
     * @param props.groups - `[{ key, label, items: [{ key, label, workspaceTitle, running }] }]`。
     * @param props.onStage - 把会话拖/点进画布。
     * @param props.onCreateSession - 在工作区里创建普通会话；收回执 Promise。
     * @param props.onCreateTarget - 在工作区里创建员工目标；收回执 Promise。
     * @param props.onDeleteSession - 删除卡片对应的会话。
     * @param props.t / props.css / props.cx - 文案、class 表、class 拼接。
     * @param props.dragMime - 拖拽时写入的私有 MIME。
     */
    const GraphPicker = memo(function GraphPicker(props) {
      const { groups, onStage, t, css, cx, dragMime, states, onCollapse, onDeleteSession, onCreateSession, onCreateTarget, onRenameSession, icons } = props;
      /*
       * 图标由画布层注入：本块不复制 svg，也不 require 图标块（包内代码块之间不能
       * 互相 require）。`icons` 缺失时组件仍然能渲染，只是图标位置为空 —— 这比
       * 整个选择器崩掉好，也让单独挂载组件的测试不必构造一整份图标表。
       */
      const { accentFor, stateBadges, createSessionIcon, createTargetIcon, renameIcon } = icons === undefined ? {} : icons;
      /** 展开的工作区 key 集合；默认全折叠，先让用户选工作区。 */
      const [open, setOpen] = useState(() => new Set());
      /**
       * 正在执行的创建动作，形如 `session:ws-a` / `target:ws-a`。
       *
       * 创建要等 Host 回执：期间把两个图标一起禁用，避免连点「创建员工」建出
       * 两条目标、或者「会话 + 员工」同时挤进同一个工作区。空值表示空闲。
       */
      const [busy, setBusy] = useState(null);
      const toggle = (key) => {
        setOpen((current) => {
          const next = new Set(current);
          if (next.has(key)) next.delete(key);
          else next.add(key);
          return next;
        });
      };
      /** 确保某个工作区是展开的（创建后要立刻看到新卡片）。 */
      const expand = (key) => {
        setOpen((current) => {
          if (current.has(key)) return current;
          const next = new Set(current);
          next.add(key);
          return next;
        });
      };
      /**
       * 触发一次创建。先展开再调用，成功与否都由调用方（视图层）写错误行；
       * 这里只负责防重入与收尾 —— 接住异常只是避免出现未处理的 Promise，
       * 具体的失败原因已经由视图层写进面板顶部的错误行。
       */
      const runCreate = (kind, key) => {
        const callback = kind === 'session' ? onCreateSession : onCreateTarget;
        if (typeof callback !== 'function' || busy !== null) return;
        setBusy(kind + ':' + key);
        expand(key);
        Promise.resolve()
          .then(() => callback(key))
          .catch(() => undefined)
          .finally(() => setBusy(null));
      };

      const rows = [];
      for (const group of groups) {
        const expanded = open.has(group.key);
        const accent = accentFor(group.key);
        /* 未归属工作区没有可创建的目标：它不是真实注册过的工作区。 */
        const canCreate = group.key !== '';
        rows.push(h('div', { key: 'g-' + group.key, className: css.graphPickerGroup },
          h('div', {
            key: 'head',
            className: cx(css.graphPickerGroupHead, expanded ? css.graphPickerGroupOpen : null),
            style: { '--pick-accent': accent },
            /*
             * 组行本身负责展开/收起。展开按钮与两个创建图标都在这一层里面：
             * 图标点击会 stopPropagation，所以不会顺带折叠/展开；测试与键盘仍能
             * 直接对组行触发点击。
             */
            onClick: () => toggle(group.key),
          },
            h('button', {
              key: 'toggle',
              type: 'button',
              className: css.graphPickerGroupToggle,
              'aria-expanded': expanded,
              title: t('graph.pickerGroupHint', { title: group.label }),
            },
              h('svg', {
                key: 'chevron',
                className: css.graphPickerChevron,
                width: 8,
                height: 8,
                viewBox: '0 0 8 8',
                'aria-hidden': true,
              }, h('path', {
                d: 'M2.5 1l3.5 3-3.5 3',
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: 1.3,
                strokeLinecap: 'round',
                strokeLinejoin: 'round',
              })),
              h('span', { key: 'label', className: css.graphPickerGroupLabel }, group.label),
              h('span', {
                key: 'dot',
                className: css.graphPickerDot,
                style: { background: accent, boxShadow: '0 0 8px ' + accent },
                'aria-hidden': true,
              })),
            canCreate
              ? h('span', { key: 'actions', className: css.graphPickerGroupActions },
                  h('button', {
                    key: 'create-session',
                    type: 'button',
                    draggable: false,
                    className: css.graphPickerGroupAction,
                    'data-group': group.key,
                    'data-kind': 'session',
                    title: t('graph.createSession'),
                    'aria-label': t('graph.createSession'),
                    disabled: busy !== null,
                    onPointerDown: (event) => event.stopPropagation(),
                    onClick: (event) => {
                      event.stopPropagation();
                      runCreate('session', group.key);
                    },
                  }, createSessionIcon()),
                  h('button', {
                    key: 'create-target',
                    type: 'button',
                    draggable: false,
                    className: css.graphPickerGroupAction,
                    'data-group': group.key,
                    'data-kind': 'target',
                    title: t('graph.createTarget'),
                    'aria-label': t('graph.createTarget'),
                    disabled: busy !== null,
                    onPointerDown: (event) => event.stopPropagation(),
                    onClick: (event) => {
                      event.stopPropagation();
                      runCreate('target', group.key);
                    },
                  }, createTargetIcon()))
              : null),
          expanded ? h('div', { key: 'items', className: css.graphPickerItems },
            group.items.map((item) => {
              const badges = stateBadges(states === undefined || states === null ? undefined : states[item.key], t);
              return h('div', {
                key: item.key,
                className: css.graphPickerItem,
                style: { '--pick-accent': accent },
                role: 'button',
                tabIndex: 0,
                draggable: true,
                'data-session': item.key,
                'data-blank': item.blank === true ? 'true' : undefined,
                title: t('graph.pickerItemHint', { title: item.label }),
                onDragStart: (event) => {
                  event.dataTransfer.setData(dragMime, item.key);
                  event.dataTransfer.setData('text/plain', item.key);
                  event.dataTransfer.effectAllowed = 'copy';
                },
                onClick: () => onStage(item.key),
                onKeyDown: (event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return;
                  event.preventDefault();
                  onStage(item.key);
                },
              },
                h('div', {
                  key: 'top',
                  className: typeof onDeleteSession === 'function' || typeof onRenameSession === 'function'
                    ? cx(css.graphPickerCardTop, css.graphPickerCardTopWithDelete)
                    : css.graphPickerCardTop,
                },
                  h('span', { key: 'ws', className: css.graphPickerCardWorkspace }, item.workspaceTitle),
                  badges.length > 0
                    ? h('span', {
                      key: 'state',
                      className: css.graphPickerCardState,
                      'data-tone': badges[0].tone,
                    }, badges[0].label)
                    : null,
                  item.running === true
                    ? h('span', { key: 'run', className: css.graphPickerCardRun, title: t('pane.running') })
                    : null),
                h('div', { key: 'label', className: css.graphPickerCardTitle }, item.label),
                h('div', { key: 'hint', className: css.graphPickerCardHint },
                  h('span', { key: 'text', className: css.graphPickerCardHintText }, t('graph.pickerDrag')),
                  h('svg', {
                    key: 'arrow',
                    className: css.graphPickerCardArrow,
                    width: 12,
                    height: 12,
                    viewBox: '0 0 12 12',
                    'aria-hidden': true,
                  }, h('path', {
                    d: 'M3 9L9 3M4.2 3H9v4.8',
                    fill: 'none',
                    stroke: 'currentColor',
                    strokeWidth: 1.2,
                    strokeLinecap: 'round',
                    strokeLinejoin: 'round',
                  }))),
                /*
                 * 右上角动作区：改名 + 删除。
                 *
                 * 所有卡片都能删：空白会话与普通会话在平台原生侧边栏里要么不显示、
                 * 要么入口很远；员工目标更是只存在本面板。统一走平台的删除确认框，
                 * 删除目标时 onDeleted 会顺手清目标记录与箭头。
                 *
                 * 改名与画布卡片上的铅笔是同一个入口（都由 GraphBoard 的弹层处理），
                 * 两处名字永远一致。
                 */
                (typeof onRenameSession === 'function' && item.renameable !== false)
                  || typeof onDeleteSession === 'function'
                  ? h('div', { key: 'actions', className: css.graphPickerActions },
                    typeof onRenameSession === 'function' && item.renameable !== false
                      ? h('button', {
                          key: 'rename-session',
                          type: 'button',
                          draggable: false,
                          className: css.graphPickerRename,
                          title: t('graph.renameCard'),
                          'aria-label': t('graph.renameNamed', { title: item.label }),
                          onPointerDown: (event) => {
                            event.preventDefault();
                            event.stopPropagation();
                          },
                          onClick: (event) => {
                            event.stopPropagation();
                            onRenameSession(item.key, item.renameTitle);
                          },
                        }, renameIcon())
                      : null,
                    typeof onDeleteSession === 'function'
                      ? h('button', {
                          key: 'delete-session',
                          type: 'button',
                          draggable: false,
                          className: css.graphPickerDelete,
                          title: t('graph.deleteSessionNamed', { title: item.label }),
                          'aria-label': t('graph.deleteSessionNamed', { title: item.label }),
                          onPointerDown: (event) => {
                            event.preventDefault();
                            event.stopPropagation();
                          },
                          onClick: (event) => {
                            event.stopPropagation();
                            onDeleteSession(item.key, item.label);
                          },
                        }, h('svg', { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
                          h('path', {
                            d: 'M3 4.5h10M6 4.5V3h4v1.5M5 4.5l.6 8h4.8l.6-8',
                            stroke: 'currentColor',
                            strokeWidth: 1.2,
                            strokeLinecap: 'round',
                            strokeLinejoin: 'round',
                          })))
                      : null)
                  : null);
              })
            ) : null));
      }

      return h('aside', { className: css.graphPicker },
        h('div', { key: 'head', className: css.graphPickerHead },
          h('div', { key: 'headTop', className: css.graphPickerHeadTop },
            h('div', { key: 'title', className: css.graphPickerTitle }, t('graph.pickerTitle')),
            typeof onCollapse === 'function'
              ? h('button', {
                  key: 'collapse',
                  type: 'button',
                  className: css.graphPickerCollapse,
                  title: t('graph.pickerCollapse'),
                  'aria-label': t('graph.pickerCollapse'),
                  onClick: onCollapse,
                }, '‹')
              : null),
          h('div', { key: 'hint', className: css.graphPickerHint }, t('graph.pickerHint'))),
        h('div', { key: 'scroll', className: css.graphPickerScroll },
          groups.length === 0
            ? h('div', { key: 'empty', className: css.graphPickerEmpty }, t('graph.pickerEmpty'))
            : rows));
    });
    GraphPicker.displayName = 'GraphPicker';

    return { GraphPicker };
  },
});
