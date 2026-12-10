/**
 * 窗格标题栏的渲染：工作区名、打开目录、替换工作区、分屏、模式、MCP、SKILL、
 * 会话选择与关闭。
 *
 * ## 为什么单独一块
 *
 * 标题栏是窗格里控件最密集的一段（约 280 行），但它只做「根据当前状态画一排按钮
 * 和菜单」。状态与回调仍留在 `PaneFrame`：新建会话、切换工作区、焦点交接都要和
 * 窗格外壳联动，搬走反而多一层回调。这里只把**渲染**拿出来，PaneFrame 传一个
 * 聚合对象，标题栏不再占窗格文件的三分之一。
 *
 * 渲染函数而不是组件：测试树按元素类型找 `Popover` / `MenuItem`，多包一层组件会
 * 让 `findAll` 找不到它们；纯函数返回的元素直接嵌进树里。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.pane.header.js')` 取得本块，
 * 再作为 `header` 注入给窗格块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.pane.header.js',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /**
     * @param props.t / props.css / props.cx - 文案与 class 名。
     * @param props.Popover / props.MenuItem / props.MenuDeleteButton - 菜单零件。
     * @param props.SplitGlyph / props.FolderGlyph / props.ReplaceGlyph / props.McpGlyph - 图标。
     * @param props.pane / props.workspace / props.floating - 窗格与工作区。
     * @param props.openBusy / props.openWorkspace - 打开目录。
     * @param props.replaceBusy / props.busy / props.replaceOpen / props.setReplaceOpen /
     *   props.setReplaceTarget / props.renderReplaceMenu - 替换工作区。
     * @param props.splitOpen / props.setSplitOpen / props.splitDirection /
     *   props.setSplitDirection / props.renderSplitMenu - 分屏。
     * @param props.presetOptions / props.presetLabel / props.presetLocked /
     *   props.sessionPreset / props.stagedPresetId / props.shownPresetId /
     *   props.pickPreset / props.presets - Agent 模式。
     * @param props.mcpStatus / props.mcpByWorkspace / props.mcpServers / props.mcpError /
     *   props.setError / props.paneActions - MCP 开关。
     * @param props.skillStatus / props.skillByWorkspace / props.skills / props.skillError /
     *   props.skillDir / props.skillErrors / props.skillControl - SKILL 开关。
     * @param props.sessionLabel / props.rows / props.sessionId / props.chooseNewSession /
     *   props.requestDeleteSession - 会话选择。
     * @param props.focusAfterCommit / props.currentDocument - 关窗格后的光标安放。
     * @returns 标题栏子节点数组。
     */
    function renderPaneHeader(props) {
      const {
        t, css, cx, Popover, MenuItem, MenuDeleteButton,
        SplitGlyph, FolderGlyph, ReplaceGlyph, McpGlyph,
        pane, workspace, floating, openBusy, openWorkspace,
        replaceBusy, busy, replaceOpen, setReplaceOpen, setReplaceTarget, renderReplaceMenu,
        splitOpen, setSplitOpen, splitDirection, setSplitDirection, renderSplitMenu,
        presetOptions, presetLabel, presetLocked, sessionPreset, stagedPresetId,
        shownPresetId, pickPreset, presets, mcpStatus, mcpByWorkspace, mcpServers,
        mcpError, setError, paneActions, skillStatus, skillByWorkspace, skills,
        skillError, skillDir, skillErrors, skillControl, sessionLabel, rows, sessionId,
        chooseNewSession, requestDeleteSession, focusAfterCommit, currentDocument,
      } = props;

      const headChildren = [
        h('div', { key: 'heading', className: css.paneHeading },
          h('span', { key: 'name', className: css.wsName, title: workspace === undefined ? undefined : workspace.title },
            workspace === undefined ? t('pane.unknownWorkspace') : workspace.title),
          h('span', { key: 'path', className: css.wsPath, title: workspace === undefined ? undefined : workspace.path },
            workspace === undefined ? '' : workspace.path)),
        /*
         * 打开工作区目录：紧跟工作区名 / 路径的一个图标按钮，把这一格显示的目录
         * 交给系统文件管理器（`remote.session.openWorkspacePath`）。
         *
         * 工作区还不知道是哪个（`workspace === undefined`）时禁用：没有路径可开，
         * 报一句「路径无效」还不如按钮直接是灰的。远端命名空间没挂上时不禁用 ——
         * 那种情况下点一下会明确说出「功能没准备好」，比一个永远点不动的按钮好。
         */
        h('button', {
          key: 'open',
          type: 'button',
          className: css.iconButton,
          title: openBusy ? t('pane.openingWorkspace') : t('pane.openWorkspace'),
          'aria-label': t('pane.openWorkspace'),
          disabled: workspace === undefined || openBusy,
          onClick: openWorkspace,
        }, h(FolderGlyph, null)),
        /*
         * 替换工作区：两级菜单（先选工作区，再选这个工作区的会话）。
         *
         * 为什么做成「每格一个图标」而不是面板顶部的一个按钮：替换是一格自己的事，
         * 按钮就在那一格身上，于是永远不必再回答「替哪一格」——省掉一层
         * 「先选窗格」的菜单，也不会点错格子。位置语义见 renderReplaceMenu。
         *
         * 浮窗里不提供：浮窗对应的是「点开的这张卡片」，换工作区会让它与卡片对不上。
         */
        ...(floating ? [] : [h(Popover, {
          key: 'replace',
          icon: h(ReplaceGlyph, null),
          title: t('pane.replaceHint'),
          align: 'end',
          /*
           * 新建会话/新建工作区是异步的：在它跑完之前不能再开这个菜单，否则用户
           * 可能先选了别的会话，等旧请求回来又把这一格覆盖回旧目标。
           */
          disabled: replaceBusy || busy,
          open: replaceOpen,
          onOpenChange: (next) => {
            setReplaceOpen(next);
            // 关闭时回到第一级；下次打开不会停在上次那个工作区的会话列表里。
            if (next !== true) setReplaceTarget(null);
          },
        }, renderReplaceMenu)]),
        /*
         * 分屏：一个图标按钮弹出两段菜单（方向 → 工作区）。
         *
         * 触发器上的图标跟着已选方向走，第二步里一眼能看出这次是往哪边切。
         *
         * 浮窗里不提供分屏：浮窗没有棋盘位置，分出来的格子只会进平铺布局，
         * 用户会以为它应该在浮窗内部。
         */
        ...(floating ? [] : [h(Popover, {
          key: 'split',
          icon: h(SplitGlyph, { direction: splitDirection ?? 'right' }),
          title: t('pane.splitHint'),
          align: 'end',
          open: splitOpen,
          onOpenChange: (next) => {
            setSplitOpen(next);
            if (next !== true) setSplitDirection(null);
          },
        }, renderSplitMenu)]),
      ];
      if (presetOptions.length > 0) {
        headChildren.push(h(Popover, {
          key: 'preset',
          label: presetLabel,
          title: t('pane.presetHint'),
          align: 'end',
        }, (close) => [
          ...(presetLocked
            ? [h('div', { key: 'locked', className: css.menuNote }, t('pane.presetLocked'))]
            : []),
          ...presetOptions.map((option) => h(MenuItem, {
            key: option.id,
            label: presets.presetName(option, t),
            hint: option.id === sessionPreset
              ? t('pane.presetCurrent')
              : (option.id === stagedPresetId ? t('pane.presetStaged') : undefined),
            active: option.id === shownPresetId,
            onClick: () => {
              close();
              pickPreset(option.id);
            },
          })),
        ]));
      }
      /*
       * MCP 工具开关：**按工作区**共享。
       *
       * 与上面那个「模式」控件的区别是本质的：模式是每窗格暂存、每会话生效；
       * MCP 可见性是宿主按会话 cwd 施加的策略，所以同一工作区的所有窗格读的是
       * 同一份选择 —— 在这里勾一下，别的工作区窗格不受影响、同工作区的立刻跟着变。
       *
       * 点击**不关闭**菜单：多选要能连着勾几项。
       */
      if (mcpStatus === 'ready' || mcpStatus === 'empty' || mcpStatus === 'error') {
        const workspacePath = workspace === undefined ? undefined : workspace.path;
        const mcpMap = mcpByWorkspace === undefined || mcpByWorkspace === null ? {} : mcpByWorkspace;
        const selectedMcp = workspacePath === undefined || !Array.isArray(mcpMap[workspacePath]) ? [] : mcpMap[workspacePath];
        headChildren.push(h(Popover, {
          key: 'mcp',
          /*
           * 纯图标：标题栏里已经排了「分屏 / 模式 / 会话」几个控件，MCP 再占一段文字就把
           * 窗格标题挤没了。选中数量放 `title`（悬停提示）里，不丢信息。
           */
          icon: h(McpGlyph, null),
          title: selectedMcp.length === 0
            ? t('pane.mcpHint')
            : t('pane.mcpHint') + '（' + t('pane.mcpSelected') + ' ' + selectedMcp.length + '）',
          align: 'end',
          onOpenChange: (next) => {
            /*
             * 打开时若状态不健康就重读一次：让「面板启动那一刻策略服务还没挂上」
             * 或一次瞬时失败能够自愈。否则这块面板会一直挂着错误，用户只能刷新页面。
             * 已经 ready/empty 时不重读，免得每次开菜单都打一次远端。
             */
            if (next === true && mcpStatus !== 'ready' && mcpStatus !== 'empty') paneActions.loadMcp();
          },
        }, () => [
          h('div', { key: 'note', className: css.menuNote }, t('pane.mcpNote')),
          ...(mcpStatus === 'error' && mcpError !== null && mcpError !== undefined
            ? [h('div', { key: 'err', className: css.menuNote }, t('pane.mcpFailed') + ': ' + mcpError)]
            : []),
          ...(mcpServers.length === 0
            ? [h('div', { key: 'empty', className: css.menuNote }, t('pane.mcpEmpty'))]
            : mcpServers.map((server) => {
                const on = selectedMcp.includes(server.name);
                return h(MenuItem, {
                  key: server.name,
                  label: server.name,
                  /*
                   * 与全局 server 一样只显示工具数。会话级 server 的工具数由宿主从
                   * 挂载了它的活会话里数出来；如果一个都没有（刚重启、还没勾选过），
                   * 宿主报 null —— 这时**不显示**这一个数，而不是显示 "null"。
                   */
                  hint: server.tools === null || server.tools === undefined ? undefined : String(server.tools),
                  checked: on,
                  onClick: () => {
                    if (workspacePath === undefined) return;
                    const next = on
                      ? selectedMcp.filter((name) => name !== server.name)
                      : [...selectedMcp, server.name];
                    setError(null);
                    Promise.resolve(paneActions.setMcpSelection(workspacePath, next)).then((result) => {
                      if (result !== undefined && result !== null && result.ok === false) {
                        setError(t('pane.mcpFailed') + ': ' + result.reason);
                      }
                    });
                  },
                });
              })),
        ]));
      }
      /*
       * SKILL 开关：与 MCP 完全同构 —— **按工作区**共享的一份宿主策略。
       *
       * 两个入口分工要记清楚（用户容易问「为什么设置里没有勾选」）：
       *   - 「设置 → 技能」管**目录**：技能文件放在哪儿；
       *   - 这里管**本工作区用哪些**：目录里勾上的才进模型目录，没勾的连上下文都不占。
       *
       * 只有技能库插件的客户端半边挂上来了（`skillStatus` 有值）才渲染这个按钮：
       * 没装那个插件时，窗格标题栏看起来与从前完全一样，不会多出一个点不动的图标。
       *
       * 按钮与弹层本身在 `client.skill.js`（`skillPopover`），这里只负责接线。
       */
      if (skillStatus !== undefined && skillStatus !== 'idle' && skillStatus !== 'unavailable') {
        const workspacePath = workspace === undefined ? undefined : workspace.path;
        const skillMap = skillByWorkspace === undefined || skillByWorkspace === null ? {} : skillByWorkspace;
        headChildren.push(skillControl.skillPopover({
          workspacePath,
          skills,
          byWorkspace: skillMap,
          status: skillStatus,
          error: skillError,
          dir: skillDir,
          fileErrors: skillErrors,
          t,
          onToggle: (path, next) => {
            setError(null);
            Promise.resolve(paneActions.setSkillSelection(path, next)).then((result) => {
              if (result !== undefined && result !== null && result.ok === false) {
                setError(t('pane.skillFailed') + ': ' + result.reason);
              }
            });
          },
          onReload: () => paneActions.loadSkills(),
        }));
      }
      if (floating === true) {
        /*
         * 浮窗固定显示打开时那个会话，不给切换入口：只用一段静态文字标出是哪段对话。
         */
        headChildren.push(h('span', {
          key: 'session',
          className: css.sessionLabel,
          title: sessionLabel,
        }, sessionLabel));
      } else {
        headChildren.push(h(Popover, {
          key: 'session',
          label: sessionLabel,
          title: t('pane.switchSession'),
          align: 'end',
          disabled: rows.length === 0 && sessionId === undefined,
        }, (close) => [
          h(MenuItem, {
            key: 'new',
            label: busy ? t('pane.creating') : t('pane.createSession'),
            onClick: () => {
              close();
              chooseNewSession(pane.workspaceId, 'pane');
            },
          }),
          ...rows.map((row) => {
            const label = row.blank === true && row.target === true
              ? t('pane.untitledTarget')
              : (row.displayTitle === undefined || row.displayTitle === '' ? t('pane.untitled') : row.displayTitle);
            /*
             * 每个会话一行，行尾一个垃圾桶按钮：左边那半还是「切到这个会话」，
             * 右边那半是「永久删掉它」。
             *
             * 为什么删除做在**每一行**上，而不是菜单底部一个「删除会话」：菜单里摆的就是
             * 一列会话，「删哪一个」在那一行上问最直接。底部放一个按钮，用户得先自己
             * 推出「它删的是我正看着的那一个」—— 而他想清的往往正是**别的**那一行。
             *
             * 两个按钮必须平级：`MenuItem` 自己就是 <button>，把图标按钮塞进去是无效
             * HTML（浏览器会把内层拆到外面），点击落到谁身上就说不准了。
             */
            return h('div', { key: row.id, className: css.menuRow },
              h(MenuItem, {
                label,
                // 列表里只会有真实对话（空白会话被 selectableSessions 过滤掉了），
                // 因此行尾只提示「运行中」这一种状态。
                hint: row.running === true ? t('pane.running') : undefined,
                active: row.id === sessionId,
                onClick: () => {
                  close();
                  paneActions.setSession(pane.key, row.id);
                },
              }),
              // 会话名进按钮的提示语：一列里好几个垃圾桶，只靠位置分不清删的是哪一个。
              h(MenuDeleteButton, {
                label: t('pane.deleteSessionNamed', { title: label }),
                onClick: () => {
                  close();
                  requestDeleteSession(row.id, row.displayTitle);
                },
              }));
          }),
        ]));
      }
      if (floating !== true) {
        headChildren.push(h('button', {
          key: 'close',
          type: 'button',
          className: css.iconButton,
          title: t('pane.close'),
          'aria-label': t('pane.close'),
          onClick: () => {
            /*
             * 关掉的是当前窗格时，焦点会交给顶替它位置的窗格（存储算好并返回），
             * 光标也要跟过去 —— 但必须等一帧，理由见 `focusAfterCommit`。
             * 关掉的不是当前窗格时没有接手者，光标原地不动。
             */
            const survivor = paneActions.removePane(pane.key);
            if (survivor === undefined || survivor === null) return;
            focusAfterCommit(currentDocument(), survivor);
          },
        }, h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
          h('path', { d: 'M4 4l8 8M12 4l-8 8', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round' }))));
      }

      return headChildren;
    }


    function renderNewSessionChoice(props) {
      const { css, t, newSessionChoice, confirmNewSession, setNewSessionChoice } = props;
      if (newSessionChoice === null) return null;
      return h('div', {
            key: 'new-session-choice',
            className: css.newSessionOverlay,
            onPointerDown: () => setNewSessionChoice(null),
          },
            h('div', {
              className: css.newSessionBox,
              role: 'dialog',
              'aria-label': t('pane.newSessionTitle'),
              onPointerDown: (event) => event.stopPropagation(),
            },
              h('div', { key: 'title', className: css.newSessionTitle }, t('pane.newSessionTitle')),
              h('button', {
                key: 'session',
                type: 'button',
                className: css.newSessionOption,
                onClick: () => confirmNewSession('session'),
              },
                h('span', { key: 'label', className: css.newSessionOptionLabel }, t('pane.createSession')),
                h('span', { key: 'hint', className: css.newSessionOptionHint }, t('pane.createSessionHint'))),
              h('button', {
                key: 'target',
                type: 'button',
                className: css.newSessionOption,
                onClick: () => confirmNewSession('target'),
              },
                h('span', { key: 'label', className: css.newSessionOptionLabel }, t('pane.createTarget')),
                h('span', { key: 'hint', className: css.newSessionOptionHint }, t('pane.createTargetHint'))),
              h('button', {
                key: 'cancel',
                type: 'button',
                className: css.newSessionCancel,
                onClick: () => setNewSessionChoice(null),
              }, t('pane.cancel'))));
    }

    return { renderPaneHeader, renderNewSessionChoice };
  },
});
