/**
 * 工作区相关的动作：新建空白会话、用系统文件管理器打开目录。
 *
 * 与 `client.ops.js` 的分工：
 *   - 这里只处理「宿主 / 平台服务」的交互，不碰窗格或派单图存储；
 *   - `createBlankSessionInWorkspace` 是 `paneActions.createTarget` 的前置步骤，
 *     由入口注入给 ops，避免两个块互相 require。
 *
 * 打开目录的前缀说明（`OPEN_ERROR_KEYS` / `openFailureText`）仍留在入口：
 * 它们是纯文案换算，入口底部的 `test` 导出还要用，搬来搬去没有收益。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.workspace-api.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.workspace-api.js',
  factory() {
    /**
     * @param deps.ctx - 宿主上下文。
     * @param deps.t - 翻译函数。
     * @param deps.mods - 已装载的子块（presets 的 errorText 用）。
     * @param deps.openFailureText - 入口提供的「打开失败」整句换算。
     * @param deps.sessionRemoteKey - Session 远端命名空间键（入口常量）。
     * @returns `{ createBlankSessionInWorkspace, openWorkspaceDirectory }`。
     */
    function createWorkspaceApi({ ctx, t, mods, openFailureText, sessionRemoteKey }) {
      /**
       * 在指定工作区里**真正新建**一条空白会话（不复用）。
       *
       * 「复用空白会话」是视图层的决定：任务分派图标点「创建会话」时，视图先看本工作区
       * 有没有可复用的空白会话，有就直接用；只有没有时才调到这里。因此这里必须绕过
       * 平台的复用分支 —— `connectWorkspace` 默认会挑一个空白会话复用，而目标（员工）
       * 也是空白会话，一旦被挑走，画布上已经连好的节点就会悄悄换成别的对话。
       *
       * `connectBlank(workspaceId, undefined)` 是平台服务里无复用地 `sessions.create`
       * 的运行时入口（类型里标了 private），所以先探测，旧版本没有时才退回公开方法。
       *
       * @param workspaceId - 目标工作区 id。
       * @param workspaceApi - 工作区导航服务；省略时用 ctx.uiWorkspace。
       * @returns `{ ok: true, sessionId }` 或 `{ ok: false, reason }`。
       */
      const createBlankSessionInWorkspace = async (workspaceId, workspaceApi) => {
        if (typeof workspaceId !== 'string' || workspaceId === '') {
          return { ok: false, reason: 'no workspace' };
        }
        const api = workspaceApi !== undefined && workspaceApi !== null ? workspaceApi : ctx.uiWorkspace;
        if (api === undefined || api === null || (typeof api.connectBlank !== 'function' && typeof api.connectWorkspace !== 'function')) {
          return { ok: false, reason: 'workspace service unavailable' };
        }
        try {
          const createdId = typeof api.connectBlank === 'function'
            ? await api.connectBlank(workspaceId, undefined)
            : await api.connectWorkspace(workspaceId);
          if (typeof createdId !== 'string' || createdId === '') {
            return { ok: false, reason: 'empty session id' };
          }
          /*
           * 会话表可能还没收到新会话；主动刷一次，让任务分派/平铺菜单立即看到它。
           * 刷新失败不影响会话本身，界面最多晚一个事件周期。
           */
          if (ctx.sessions !== undefined && ctx.sessions !== null && typeof ctx.sessions.refresh === 'function') {
            Promise.resolve(ctx.sessions.refresh()).catch(() => {});
          }
          return { ok: true, sessionId: createdId };
        } catch (reason) {
          return { ok: false, reason: reason instanceof Error ? reason.message : String(reason) };
        }
      };
      /**
       * 「这个部署能不能把路径交给桌面」——一次读、一直用。
       *
       * 它是部署级的事实（Host 上有没有图形环境），不是路径级的，因此每个插件实例
       * 只问一次。读失败**不记住**（下面那个 catch 会把缓存清掉），于是网络抖一下
       * 之后下一次点击还有机会。
       */
      let canOpenPath = null;
      const readCanOpenPath = async (service) => {
        if (canOpenPath === null) {
          canOpenPath = service.canOpenWorkspacePath()
            .then((result) => result.ok === true && result.value === true);
        }
        try {
          return await canOpenPath;
        } catch (error) {
          canOpenPath = null;
          throw error;
        }
      };

      /**
       * 用系统文件管理器打开一个工作区目录。
       *
       * 与模式选择那条路一样：**不抛异常**，一律返回 `{ ok: true }` 或
       * `{ ok: false, reason }`，其中 `reason` 是已经翻好的一整句人话，
       * 由窗格直接显示在它自己的错误行里。
       *
       * @param path - 工作区目录路径。
       * @returns `{ ok: true }` 或 `{ ok: false, reason }`。
       */
      const openWorkspaceDirectory = async (path) => {
        const service = ctx.get(sessionRemoteKey);
        if (service === undefined || typeof service.openWorkspacePath !== 'function') {
          return { ok: false, reason: t('pane.openFailed') + ': ' + t('pane.openNoService') };
        }
        let available;
        try {
          available = await readCanOpenPath(service);
        } catch (error) {
          return { ok: false, reason: t('pane.openFailed') + ': ' + mods.presets.errorText(error) };
        }
        // 没有图形环境的部署：说清是「这个部署不行」，而不是让底层报一句 ENOENT。
        if (available !== true) {
          return { ok: false, reason: t('pane.openFailed') + ': ' + t('pane.openNoDesktop') };
        }
        let result;
        try {
          result = await service.openWorkspacePath({ path });
        } catch (error) {
          return { ok: false, reason: t('pane.openFailed') + ': ' + mods.presets.errorText(error) };
        }
        if (result.ok === true) return { ok: true };
        return { ok: false, reason: openFailureText(result.error, t) };
      };

      return { createBlankSessionInWorkspace, openWorkspaceDirectory };
    }

    return { createWorkspaceApi };
  },
});
