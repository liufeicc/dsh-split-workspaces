/**
 * 平铺面板的两个外接浮窗入口：视频逐帧查看、图片编辑。
 *
 * 两个服务都由别的插件在客户端用 `ctx.provide` 发布，本插件**不**把它们写进
 * inject 列表：inject 是「本插件激活的前置条件」，写进去就等于要求那两个插件
 * 先加载完，形成耦合。这里只做三件事：
 *
 *   1. 用 `ctx.inject` 订阅服务出现 / 消失，维护一个很小的可用性 store；
 *   2. 提供服务时给出 `open()`，没服务时按钮不渲染；
 *   3. 点击时才 `ctx.get`，拿到就转交给真正的浮窗实现。
 *
 * 抽成独立块的理由：入口已经同时管装配、布局、动作、会话删除；浮窗入口与它们
 * 没有依赖关系，放在一起只会让入口更难读。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.overlays.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.overlays.js',
  factory() {
    /**
     * @param deps.ctx - 宿主上下文（只用到 `inject` / `effect` / `get`）。
     * @returns `{ videoViewerStore, openVideoViewer, imageEditorStore, openImageEditor }`。
     */
    function createOverlays({ ctx }) {
      const VIDEO_VIEWER_SERVICE_KEY = 'videoFrameViewer';
      const videoViewerStore = (() => {
        let available = false;
        const listeners = new Set();
        return {
          getSnapshot: () => available,
          subscribe: (listener) => {
            listeners.add(listener);
            return () => {
              listeners.delete(listener);
            };
          },
          set(next) {
            if (next === available) return;
            available = next;
            for (const listener of [...listeners]) listener();
          },
        };
      })();
      ctx.inject([VIDEO_VIEWER_SERVICE_KEY], (scope) => {
        scope.effect(() => {
          videoViewerStore.set(true);
          return () => videoViewerStore.set(false);
        }, 'split-workspaces: video viewer availability');
      });
      /**
       * 打开视频逐帧查看浮窗。
       * @returns 是否已经交给视频插件；服务不在时返回 false。
       */
      const openVideoViewer = () => {
        const service = ctx.get(VIDEO_VIEWER_SERVICE_KEY);
        if (service === undefined || service === null || typeof service.open !== 'function') return false;
        return service.open() !== false;
      };
      /*
       * 「图片编辑」浮窗的调用入口，由 @local/dsh-image-editor 的客户端半边
       * 用 ctx.provide 发布 `{ open(), close(), toggle(), isOpen(), subscribe }`。
       *
       * 规则与上面的视频查看完全一致：服务不进本插件的 inject 列表（避免把另一个
       * 插件的加载顺序变成自己的前置条件），点击时惰性 ctx.get；服务不在时按钮
       * 不渲染。可用性用一个独立的小 store 镜像，ctx.inject 负责在服务出现/消失
       * 时回调 —— 两个插件谁先加载都不影响按钮最终可用。
       */
      const IMAGE_EDITOR_SERVICE_KEY = 'imageEditor';
      const imageEditorStore = (() => {
        let available = false;
        const listeners = new Set();
        return {
          getSnapshot: () => available,
          subscribe: (listener) => {
            listeners.add(listener);
            return () => {
              listeners.delete(listener);
            };
          },
          set(next) {
            if (next === available) return;
            available = next;
            for (const listener of [...listeners]) listener();
          },
        };
      })();
      ctx.inject([IMAGE_EDITOR_SERVICE_KEY], (scope) => {
        scope.effect(() => {
          imageEditorStore.set(true);
          return () => imageEditorStore.set(false);
        }, 'split-workspaces: image editor availability');
      });
      /**
       * 打开图片编辑浮窗。
       * @returns 是否已经交给图片编辑插件；服务不在时返回 false。
       */
      const openImageEditor = () => {
        const service = ctx.get(IMAGE_EDITOR_SERVICE_KEY);
        if (service === undefined || service === null || typeof service.open !== 'function') return false;
        return service.open() !== false;
      };

      return { videoViewerStore, openVideoViewer, imageEditorStore, openImageEditor };
    }

    return { createOverlays };
  },
});
