/**
 * 任务分派画布的单张卡片。
 *
 * 从 `client.graph.view.js` 拆出：一张卡片的 render 同时包含小人状态、说话开关、
 * 标题/状态徽标和右上角动作按钮。组件用 `memo` 包裹：画布因为卡片状态轮询或
 * 悬停补全文重渲染时，卡对象和其他 props 没变的卡片可以整块跳过。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.graph.card.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.graph.card.js',
  factory(require) {
    const React = require('react');
    const { memo } = React;
    const h = React.createElement;

    /**
     * @param props.card - 卡片数据（key/label/workspaceKey/workspaceTitle/running/target/renameable）。
     * @param props.item - 布局项 `{ x, y, w, h, staged }`。
     * @param props.state - 这张卡片的 Host 状态 `{ goal, terminal, reviewOwned, reviewWaiting }`。
     * @param props.speaking - 是否处于「说话」状态。
     * @param props.preview - turnOutline 本地预览（只取 turn 号用于判断是否要补全文）。
     * @param props.t / css / cx / icons - 注入的翻译、样式与图标。
     * @param props.actions - 画布动作对象。
     * @param props.canRename - 当前部署是否支持重命名。
     * @param props.onHoverEnter / onHoverLeave / openRename / openWorkNote - 由画布提供的稳定回调。
     */
    function GraphCardView(props) {
      const {
        key: cardKey, card, item, state, speaking, preview, t, css, cx, icons, actions,
        canRename, onHoverEnter, onHoverLeave, openRename, openWorkNote, onPortDown,
      } = props;
      const { accentFor, agentGlyph, stateBadges, renameIcon, workNoteIcon, talkIcon } = icons;
      const canRenameCard = canRename && card.renameable !== false;
      const canWorkNoteCard = typeof actions.readWorkNote === 'function'
        && typeof actions.saveWorkNote === 'function'
        && typeof actions.clearWorkNote === 'function';
      const isStaged = item.staged === true;
      const hasActions = canRenameCard
        || canWorkNoteCard
        || isStaged
        || (card.target === true && typeof actions.deleteSession === 'function');
      const label = card.label === undefined || card.label === '' ? t('pane.untitled') : card.label;
      const badges = stateBadges(state, t);

      return h('div', {
        key: cardKey,
        className: css.graphCard,
        style: {
          left: item.x + 'px',
          top: item.y + 'px',
          width: item.w + 'px',
          height: item.h + 'px',
          // 同一个工作区同一色；顶层光条、悬停边框和出线端口都跟着它走。
          '--card-accent': accentFor(card.workspaceKey === undefined || card.workspaceKey === '' ? card.key : card.workspaceKey),
        },
        'data-session': card.key,
        'data-running': card.running === true ? 'true' : 'false',
        'data-staged': isStaged ? 'true' : 'false',
        // data-workspace：卡片所属工作区 key（未归属工作区为空串），拖动排序按它把待连线卡片归组。
        'data-actions': hasActions ? 'true' : undefined,
        'data-workspace': card.workspaceKey === undefined ? '' : card.workspaceKey,
        /*
         * 点卡片 = 打开这张卡片对应会话的浮动窗格（输入、切会话都照旧）。
         * 不再切回平铺：任务分派里点开一段对话看细节，不该把画布本身关掉。
         */
        onClick: () => actions.openFloating(card.key),
      },
        /*
         * 卡片左侧的小人与右侧内容分成两块：小人块固定在最左边，用一条竖线
         * 与内容隔开。小人块负责悬停问答预览，点击事件仍然冒泡到卡片本身。
         */
        h('div', {
          key: 'agent',
          className: css.graphCardAgent,
          'data-speaking': speaking ? 'true' : 'false',
          onMouseEnter: (event) => onHoverEnter(card.key, event, preview?.turn ?? null),
          onMouseLeave: () => onHoverLeave(card.key),
        },
          agentGlyph(css),
          h('button', {
            key: 'talk',
            type: 'button',
            className: cx(css.graphTalk, speaking ? css.graphTalkOn : null),
            title: speaking ? t('graph.talkHintOn') : t('graph.talkHintOff'),
            'aria-label': speaking ? t('graph.talkHintOn') : t('graph.talkHintOff'),
            'aria-pressed': speaking,
            'data-action': 'toggle-talk',
            onPointerDown: (event) => {
              event.preventDefault();
              event.stopPropagation();
            },
            onClick: (event) => {
              event.stopPropagation();
              if (typeof actions.toggleTalker === 'function') actions.toggleTalker(card.key);
            },
          }, talkIcon(speaking))),
        h('div', { key: 'body', className: css.graphCardBody },
          h('div', { key: 'ws', className: css.graphCardWorkspace }, card.workspaceTitle),
          h('div', { key: 'title', className: css.graphCardTitle }, label),
          h('div', { key: 'meta', className: css.graphCardMeta },
            card.running === true
              ? h('span', { key: 'dot', className: css.graphCardRunning }, t('pane.running'))
              : null,
            badges.map((badge) => h('span', {
              key: badge.key,
              className: css.graphCardState,
              'data-tone': badge.tone,
            }, badge.label)),
            isStaged
              ? h('span', { key: 'staged', className: css.graphCardStaged }, t('graph.stagedBadge'))
              : null)),
        hasActions
          ? h('div', { key: 'actions', className: css.graphCardActions },
            canRenameCard
              ? h('button', {
                  key: 'rename',
                  type: 'button',
                  className: css.graphCardRename,
                  title: t('graph.renameCard'),
                  'aria-label': t('graph.renameNamed', { title: label }),
                  onPointerDown: (event) => {
                    // 阻止卡片开始拖动；点击落到按钮上时不该同时打开浮窗。
                    event.preventDefault();
                    event.stopPropagation();
                  },
                  onClick: (event) => {
                    event.stopPropagation();
                    openRename(card.key, card.renameTitle);
                  },
                }, renameIcon())
              : null,
            canWorkNoteCard
              ? h('button', {
                  key: 'work-note',
                  type: 'button',
                  className: css.graphCardWorkNote,
                  title: t('graph.workNote'),
                  'aria-label': t('graph.workNoteNamed', { title: label }),
                  onPointerDown: (event) => {
                    event.preventDefault();
                    event.stopPropagation();
                  },
                  onClick: (event) => {
                    event.stopPropagation();
                    openWorkNote(card.key, label);
                  },
                }, workNoteIcon())
              : null,
            isStaged
              ? h('button', {
                  key: 'remove',
                  type: 'button',
                  className: css.graphCardRemove,
                  title: t('graph.removeStaged'),
                  'aria-label': t('graph.removeStaged'),
                  onPointerDown: (event) => event.stopPropagation(),
                  onClick: (event) => {
                    event.stopPropagation();
                    actions.unstageSession(card.key);
                  },
                }, h('svg', { width: 9, height: 9, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
                  h('path', {
                    d: 'M4 4l8 8M12 4l-8 8',
                    stroke: 'currentColor',
                    strokeWidth: 1.6,
                    strokeLinecap: 'round',
                  })))
              : null,
            card.target === true && typeof actions.deleteSession === 'function'
              ? h('button', {
                  key: 'delete-target',
                  type: 'button',
                  className: css.graphCardDelete,
                  title: t('graph.deleteSessionNamed', { title: label }),
                  'aria-label': t('graph.deleteSessionNamed', { title: label }),
                  onPointerDown: (event) => event.stopPropagation(),
                  onClick: (event) => {
                    event.stopPropagation();
                    actions.deleteSession(card.key, label);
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
          : null,
        /*
         * 出线端口：拖动起点。用 `pointerdown` 而不是 `click`，因为这是一次拖动；
         * `stopPropagation` 保证它不会顺带把卡片自己的点击也点出去。
         */
        h('button', {
          key: 'port',
          type: 'button',
          className: css.graphPort,
          title: t('graph.dragHint'),
          'aria-label': t('graph.dragHint'),
          onPointerDown: (event) => onPortDown(event, card.key),
          onClick: (event) => event.stopPropagation(),
        }));
    }

    const GraphCard = memo(GraphCardView);
    return { GraphCard };
  },
});
