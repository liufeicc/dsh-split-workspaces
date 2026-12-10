/**
 * 平铺面板的客户端公共工具块。
 *
 * ## 为什么需要它
 *
 * DSH 的包内代码块之间不能互相 `require`，每个 `client.*.js` 都是独立注册的模块。
 * 代价是一些**与业务无关的小工具**会在每个块里各写一遍：错误文本转换、延时、
 * 「远端命名空间还没挂上就再试一次」。这些副本一旦漂移，同一类失败在不同界面上
 * 会得到不同文案、不同重试次数，排查时很难看出它们其实是同一件事。
 *
 * 本块只放**不依赖 React、不依赖任何 store** 的纯工具，由入口块装载后显式注入给
 * 需要它的块。这样：
 *   - 副本只剩一份；
 *   - 每个块仍然可以独立装载（入口没注入时不会崩，见各调用点的默认值）；
 *   - 测试可以单独测这些工具，不需要渲染界面。
 *
 * ## 这里不放什么
 *
 * 不放任何带业务语义的东西：不知道「绑定表」「MCP 服务器」「技能库」是什么，
 * 只接收一个 probe 函数并负责重试。业务判断留在调用方，避免公共块变成第二个
 * 上帝模块。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.shared.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.shared.js',
  factory() {
    /**
     * 把任意抛出物转成一句人能读的话。
     *
     * Host 的远端错误有时是 `Error`，有时是 `{ code, message }` 包装，有时是字符串。
     * 界面上只需要一句可显示的文字，不需要保留错误类型。
     *
     * @param reason - 捕获到的异常。
     * @returns 字符串；`undefined` / `null` 会得到 `'undefined'` / `'null'`，与
     *   原先各块的实现保持一致（调用方通常已经先判空）。
     */
    function errorText(reason) {
      return reason instanceof Error ? reason.message : String(reason);
    }

    /**
     * 等一段时间。
     *
     * @param ms - 毫秒。
     * @returns 到点兑现的 Promise。
     */
    function sleep(ms) {
      return new Promise((resolve) => {
        setTimeout(resolve, ms);
      });
    }

    /**
     * 反复尝试一个异步探测，直到拿到「有结论」的值。
     *
     * 「有结论」由 `isReady` 判定，默认是「不是 undefined / null」。这一点很重要：
     * 有些 probe 用 `false` 表示一个**有效结论**（例如「Host 上确实没有保存过布局」），
     * 不能把 `false` 当成「还没就绪」继续重试。
     *
     * 重试次数包含第一次尝试：`attempts = 5` 表示最多调用 probe 5 次、间隔 4 次。
     *
     * 取消：`shouldStop()` 返回 true 时立刻退出，结果 `reason: 'cancel'`。调用方用
     * 它处理组件卸载 / effect 清理；不传就只靠次数耗尽。
     *
     * @param probe - 返回任意值的函数（可以是 async）。
     * @param options.attempts - 最多尝试次数，默认 10。
     * @param options.delayMs - 每次重试前的等待，默认 300ms。
     * @param options.isReady - 判断「这次结果算不算结论」，默认非空即结论。
     * @param options.shouldStop - 取消判断。
     * @returns `{ ok: true, value }`、`{ ok: false, reason }`；
     *   `reason` 是 probe 抛出的异常、`'cancel'`，或次数耗尽时的 `'timeout'`。
     */
    async function retryRemote(probe, options = {}) {
      const attempts = Number.isInteger(options.attempts) && options.attempts > 0 ? options.attempts : 10;
      const delayMs = Number.isFinite(options.delayMs) && options.delayMs >= 0 ? options.delayMs : 300;
      const isReady = typeof options.isReady === 'function'
        ? options.isReady
        : (value) => value !== undefined && value !== null;
      const shouldStop = typeof options.shouldStop === 'function' ? options.shouldStop : () => false;

      for (let round = 0; round < attempts; round += 1) {
        if (shouldStop() === true) return { ok: false, reason: 'cancel' };
        let value;
        try {
          value = await probe();
        } catch (reason) {
          /*
           * 探测本身抛错就立刻结束，不再重试。
           *
           * 远端「还没挂上」的正常表现是返回 undefined，不是抛错；抛错意味着服务
           * 在、但这次调用失败了。继续重试会把一个真正的错误拖成几秒钟的转圈，
           * 调用方也拿不到失败原因。与原先各块的 `.catch(() => done)` 语义一致。
           */
          return { ok: false, reason };
        }
        if (shouldStop() === true) return { ok: false, reason: 'cancel' };
        if (isReady(value) === true) return { ok: true, value };
        if (round === attempts - 1) break;
        await sleep(delayMs);
      }
      return { ok: false, reason: 'timeout' };
    }

    /**
     * 等一个远端命名空间挂上。
     *
     * 与 `retryRemote` 的区别：这里 probe 是同步的 `getService()`，返回服务对象或
     * undefined；拿到就立刻返回，不需要包 Promise。原先 `client.dispatch.js` 里
     * 有一份逐字实现，抽出来给所有「惰性解析远端服务」的块共用。
     *
     * @param getService - 返回服务或 undefined 的函数；允许它抛错（当作未挂上）。
     * @param attempts - 最多尝试次数，默认 16。
     * @param delayMs - 每次间隔，默认 120ms。
     * @returns 服务对象，或 undefined。
     */
    async function waitForService(getService, attempts = 16, delayMs = 120) {
      for (let index = 0; index < attempts; index += 1) {
        let service;
        try {
          service = getService();
        } catch {
          service = undefined;
        }
        if (service !== undefined && service !== null) return service;
        if (index === attempts - 1) return undefined;
        await sleep(delayMs);
      }
      return undefined;
    }

    return { errorText, sleep, retryRemote, waitForService };
  },
});
