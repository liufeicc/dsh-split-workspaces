/**
 * 窗格标题栏里的两个两段式菜单：替换工作区、分屏。
 *
 * 它们只把「当前状态 + 回调」画成一列 `MenuItem`，不持有状态、不发请求；状态与
 * 真正的动作仍留在 `PaneFrame`。拆出来的理由与标题栏相同：菜单占了两百多行，
 * 和窗格的拖拽、焦点、会话挂载混在一起时很难单独读。
 *
 * 渲染函数而不是组件：测试树按元素类型找 `MenuItem`，多包一层会让 `findAll`
 * 找不到它们。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.pane.menus.js')` 取得本块，
 * 再作为 `menus` 注入给窗格块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.pane.menus.js',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    /**
     * 替换工作区的两级菜单：先选工作区，再选该工作区的会话。
     *
     * @param props.close - Popover 给的关闭函数。
     * @param props.t / props.css - 文案与 class 名。
     * @param props.MenuItem - 菜单行组件。
     * @param props.replaceBusy / props.replaceTarget / props.replaceChoices /
     *   props.setReplaceTarget - 菜单状态与候选。
     * @param props.workspace / props.workspaceSessions / props.sessionId - 当前窗格。
     * @param props.chooseNewSession / props.replaceWithSession /
     *   props.replaceWithNewWorkspace - 选中后的动作。
     * @returns 菜单子节点数组。
     */
    function renderReplaceMenu(props) {
      const {
        close, t, css, MenuItem, replaceBusy, replaceTarget, replaceChoices,
        setReplaceTarget, workspace, workspaceSessions, sessionId,
        chooseNewSession, replaceWithSession, replaceWithNewWorkspace,
      } = props;
      const createNew = h(MenuItem, {
        key: 'new-workspace',
        label: replaceBusy ? t('pane.replacing') : t('panel.newWorkspace'),
        hint: t('panel.newWorkspaceHint'),
        onClick: () => {
          close();
          replaceWithNewWorkspace();
        },
      });

      /* 第一级：选工作区。 */
      if (replaceTarget === null) {
        if (replaceChoices.length === 0) {
          return [createNew, h('div', { key: 'none', className: css.menuNote }, t('panel.noWorkspace'))];
        }
        return [
          createNew,
          h('div', { key: 'note', className: css.menuNote }, t('pane.replacePickWorkspace')),
          ...replaceChoices.map((choice) => h(MenuItem, {
            key: choice.workspaceId,
            label: choice.title,
            hint: choice.open ? t('pane.workspaceOpen') : choice.path,
            onClick: () => setReplaceTarget(choice.workspaceId),
          })),
        ];
      }

      /* 第二级：选这个工作区的会话。 */
      const target = replaceChoices.find((choice) => choice.workspaceId === replaceTarget);
      const targetTitle = target === undefined ? replaceTarget : target.title;
      const sameWorkspace = workspace !== undefined && workspace.workspaceId === replaceTarget;
      const sessions = workspaceSessions.get(replaceTarget) ?? [];
      const back = h(MenuItem, {
        key: 'back',
        label: t('pane.replaceBack'),
        hint: targetTitle,
        onClick: () => setReplaceTarget(null),
      });
      const newSession = h(MenuItem, {
        key: 'new-session',
        label: replaceBusy ? t('pane.creating') : t('pane.createSession'),
        hint: targetTitle,
        onClick: () => {
          const workspaceId = replaceTarget;
          close();
          setReplaceTarget(null);
          chooseNewSession(workspaceId, 'replace');
        },
      });
      const rows = sessions.map((row) => {
        const label = row.blank === true && row.target === true
          ? t('pane.untitledTarget')
          : (row.displayTitle === undefined || row.displayTitle === '' ? t('pane.untitled') : row.displayTitle);
        return h(MenuItem, {
          key: row.id,
          label,
          hint: row.running === true ? t('pane.running') : undefined,
          active: sameWorkspace && row.id === sessionId,
          onClick: () => {
            const workspaceId = replaceTarget;
            close();
            setReplaceTarget(null);
            replaceWithSession(workspaceId, row.id);
          },
        });
      });
      return [
        h('div', { key: 'note', className: css.menuNote }, t('pane.replacePickSession')),
        back,
        newSession,
        ...rows,
        ...(sessions.length === 0
          ? [h('div', { key: 'no-session', className: css.menuNote }, t('pane.noSession'))]
          : []),
      ];
    }

    /**
     * 分屏的两级菜单：先选方向，再选新窗格放哪个工作区。
     *
     * @param props.close / props.t / props.css / props.MenuItem - 同上。
     * @param props.splitDirection / props.setSplitDirection / props.model -
     *   方向与模型里的方向表。
     * @param props.SPLIT_LABEL_KEYS - 方向 → 词典键。
     * @param props.workspaceBusy / props.workspaceChoices / props.splitIntoNewWorkspace -
     *   候选与新建工作区动作。
     * @param props.paneActions / props.pane - 真正执行分屏。
     * @returns 菜单子节点数组。
     */
    function renderSplitMenu(props) {
      const {
        close, t, css, MenuItem, splitDirection, setSplitDirection, model,
        SPLIT_LABEL_KEYS, workspaceBusy, workspaceChoices, splitIntoNewWorkspace,
        paneActions, pane,
      } = props;
      if (splitDirection === null) {
        return model.SPLIT_DIRECTIONS.map((direction) => h(MenuItem, {
          key: direction,
          label: t(SPLIT_LABEL_KEYS[direction]),
          onClick: () => setSplitDirection(direction),
        }));
      }
      // 「返回」把方向当提示挂在右边，于是第二步里也看得见自己选的是哪个方向。
      const back = h(MenuItem, {
        key: 'back',
        label: t('pane.splitBack'),
        hint: t(SPLIT_LABEL_KEYS[splitDirection]),
        onClick: () => setSplitDirection(null),
      });
      // 「新建工作区…」刻意排在返回之后、工作区列表之前：它是一条动作，
      // 其余行是数据。一个工作区都没注册过时它照样在，于是棋盘仍能长出第一格。
      const createNew = h(MenuItem, {
        key: 'new-workspace',
        label: workspaceBusy ? t('panel.adding') : t('panel.newWorkspace'),
        hint: t('panel.newWorkspaceHint'),
        onClick: () => {
          close();
          splitIntoNewWorkspace();
        },
      });
      const note = h('div', { key: 'note', className: css.menuNote }, t('pane.splitPickWorkspace'));
      if (workspaceChoices.length === 0) {
        return [note, back, createNew, h('div', { key: 'none', className: css.menuNote }, t('panel.noWorkspace'))];
      }
      return [note, back, createNew, ...workspaceChoices.map((choice) => h(MenuItem, {
        key: choice.workspaceId,
        label: choice.title,
        hint: choice.open ? t('pane.workspaceOpen') : choice.path,
        onClick: () => {
          // 先关菜单、再复位到第一步，最后才分屏：复位不依赖 Popover 的内部约定，
          // 读这段代码的人一眼就能看出「选完工作区，菜单回到第一步」。
          close();
          setSplitDirection(null);
          paneActions.splitPane(pane.key, splitDirection, choice.workspaceId);
        },
      }))];
    }

    return { renderReplaceMenu, renderSplitMenu };
  },
});
