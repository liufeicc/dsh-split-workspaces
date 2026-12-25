/**
 * 任务分派卡片的悬停问答预览。
 *
 * 从 `client.graph.view.js` 拆出的独立 hook：它只负责
 *   - 固定定位浮层、隐藏宽限与滚轮接管；
 *   - 先用 turnOutline 预览秒显，再后台读完整问答并缓存（最多 50 个会话）；
 *   - 鼠标移出小人和浮层后自动隐藏。
 * 画布只负责传入卡片、预览 Map、动作与翻译/样式。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.graph.hover.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.graph.hover.js',
  factory(require) {
    const React = require('react');
    const { useCallback, useEffect, useRef, useState } = React;
    const h = React.createElement;

    /**
     * @param deps.cards - 画布卡片（用于定位预览标题）。
     * @param deps.previews - turnOutline 本地预览 Map（sessionId → preview）。
     * @param deps.actions - 画布动作，至少包含 loadLatestTurn。
     * @param deps.t / deps.css - 翻译与样式。
     * @returns `{ previewNode, handlePreviewEnter, schedulePreviewHide }`。
     */
    function useGraphHoverPreview(deps) {
      const { cards, previews, actions, t, css } = deps;
      /**
       * 当前悬停预览：`{ key, left, top, width, maxHeight }`；位置用固定定位的视口坐标。
       */
      const [preview, setPreview] = useState(null);
      const previewRef = useRef(null);
      /** 后台补回来的完整问答，只在画布内部更新。 */
      const [fullTurns, setFullTurns] = useState(() => new Map());
      const fullTurnLoading = useRef(new Set());
      const previewsRef = useRef(previews);
      previewsRef.current = previews;
      const fullTurnsRef = useRef(fullTurns);
      fullTurnsRef.current = fullTurns;
      const previewHideTimer = useRef(null);
      const cancelPreviewHide = useCallback(() => {
        if (previewHideTimer.current !== null) {
          clearTimeout(previewHideTimer.current);
          previewHideTimer.current = null;
        }
      }, []);
      const schedulePreviewHide = useCallback((key) => {
        cancelPreviewHide();
        const timer = setTimeout(() => {
          previewHideTimer.current = null;
          setPreview((current) => (current !== null && current.key === key ? null : current));
        }, 320);
        if (timer !== null && typeof timer === 'object' && typeof timer.unref === 'function') timer.unref();
        previewHideTimer.current = timer;
      }, [cancelPreviewHide]);
      useEffect(() => () => {
        if (previewHideTimer.current !== null) clearTimeout(previewHideTimer.current);
      }, []);
      /*
       * 展开框出现后接管滚轮：不管鼠标还停在小人上还是已经移进框里，
       * 滚轮都滚动预览内容，不再带动下面的任务分派画布；框隐藏后立刻失效。
       */
      const previewOpen = preview !== null;
      useEffect(() => {
        if (!previewOpen || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
          return undefined;
        }
        const onWheel = (event) => {
          const node = previewRef.current;
          if (node === null || node === undefined) return;
          event.preventDefault();
          node.scrollTop += event.deltaY;
        };
        window.addEventListener('wheel', onWheel, { passive: false });
        return () => window.removeEventListener('wheel', onWheel);
      }, [previewOpen]);
      /** 鼠标进入小人时记录位置并立刻显示；有预览框后点击事件仍归卡片。 */
      const showPreview = useCallback((key, event) => {
        cancelPreviewHide();
        const element = event?.currentTarget;
        const cardElement = element?.parentElement ?? element;
        const rect = cardElement !== undefined && cardElement !== null
          && typeof cardElement.getBoundingClientRect === 'function'
          ? cardElement.getBoundingClientRect()
          : null;
        if (rect === null || typeof window === 'undefined') {
          setPreview({ key, left: 12, top: 12, width: 640, maxHeight: null });
          return;
        }
        const width = Math.min(720, Math.max(360, window.innerWidth - 24));
        const right = rect.right + 12;
        const left = right + width > window.innerWidth - 12
          ? Math.max(12, rect.left - width - 12)
          : right;
        const top = Math.max(12, Math.min(rect.top, Math.max(12, window.innerHeight - 280)));
        setPreview({
          key,
          left,
          top,
          width,
          maxHeight: Math.max(180, window.innerHeight - top - 12),
        });
      }, [cancelPreviewHide]);
      /**
       * 悬停时后台补全文：同一轮已有完整回答就不重复请求；最多缓存 50 个会话。
       */
      const requestFullTurn = useCallback((sessionId, expectedTurn) => {
        if (typeof sessionId !== 'string' || sessionId === '') return;
        const currentPreviews = previewsRef.current;
        const base = currentPreviews !== undefined && currentPreviews !== null
          && typeof currentPreviews.get === 'function' ? currentPreviews.get(sessionId) : undefined;
        const cached = fullTurnsRef.current.get(sessionId);
        const sameTurn = cached !== undefined && cached.turn !== null
          && (expectedTurn === null || expectedTurn === undefined || cached.turn >= expectedTurn);
        const missingAnswer = cached !== undefined && cached.response === ''
          && base !== undefined && base.response !== '';
        if (sameTurn && !missingAnswer) return;
        if (fullTurnLoading.current.has(sessionId)) return;
        const loader = actions !== undefined && actions !== null ? actions.loadLatestTurn : undefined;
        if (typeof loader !== 'function') return;
        fullTurnLoading.current.add(sessionId);
        Promise.resolve(loader(sessionId)).then((result) => {
          fullTurnLoading.current.delete(sessionId);
          if (result === null || result === undefined || result.ok !== true) return;
          const next = {
            turn: Number.isFinite(result.turn) ? result.turn : null,
            prompt: typeof result.prompt === 'string' ? result.prompt : '',
            response: typeof result.response === 'string' ? result.response : '',
          };
          setFullTurns((current) => {
            const copy = new Map(current);
            if (!copy.has(sessionId) && copy.size >= 50) {
              const oldest = copy.keys().next().value;
              copy.delete(oldest);
            }
            copy.set(sessionId, next);
            fullTurnsRef.current = copy;
            return copy;
          });
        }).catch(() => {
          fullTurnLoading.current.delete(sessionId);
        });
      }, [actions]);
      /** 卡片进入小人区域：立刻显示本地预览，并触发后台补全文。 */
      const handlePreviewEnter = useCallback((sessionId, event, expectedTurn) => {
        showPreview(sessionId, event);
        requestFullTurn(sessionId, expectedTurn);
      }, [showPreview, requestFullTurn]);

      let previewNode = null;
      if (preview !== null) {
        const previewCard = cards.find((card) => card.key === preview.key);
        if (previewCard !== undefined) {
          const base = previews !== undefined && previews !== null && typeof previews.get === 'function'
            ? previews.get(preview.key)
            : undefined;
          const full = fullTurns.get(preview.key);
          let data = base;
          if (full !== undefined) {
            const sameTurn = base === undefined || base.turn === null || full.turn === null || full.turn >= base.turn;
            if (sameTurn && (full.prompt !== '' || full.response !== '')) {
              const mergedResponse = full.response || base?.response || '';
              data = {
                ...(base === undefined ? {} : base),
                turn: full.turn,
                prompt: full.prompt || base?.prompt || '',
                response: mergedResponse,
                replying: mergedResponse === '' && base?.replying === true,
                full: true,
              };
            }
          }
          const label = previewCard.label === undefined || previewCard.label === ''
            ? t('pane.untitled')
            : previewCard.label;
          const prompt = data === undefined ? '' : data.prompt;
          const response = data === undefined ? '' : data.response;
          const emptyAnswer = response === '' && data?.replying !== true;
          const style = {
            left: preview.left + 'px',
            top: preview.top + 'px',
            width: preview.width + 'px',
          };
          if (preview.maxHeight !== null) style.maxHeight = preview.maxHeight + 'px';
          previewNode = h('div', {
            key: 'preview',
            ref: previewRef,
            className: css.graphPreview,
            style,
            'data-preview-for': preview.key,
            onMouseEnter: cancelPreviewHide,
            onMouseLeave: () => schedulePreviewHide(preview.key),
          },
            h('div', { className: css.graphPreviewTitle }, label),
            data === undefined
              ? h('div', { className: css.graphPreviewEmpty }, t('graph.previewEmpty'))
              : [
                  h('div', { key: 'question', className: css.graphPreviewRow },
                    h('span', { className: css.graphPreviewLabel }, t('graph.previewQuestion')),
                    h('span', { className: css.graphPreviewText }, prompt === '' ? '—' : prompt)),
                  h('div', { key: 'answer', className: css.graphPreviewRow },
                    h('span', { className: css.graphPreviewLabel }, t('graph.previewAnswer')),
                    h('span', {
                      className: css.graphPreviewText,
                      'data-empty': emptyAnswer ? 'true' : 'false',
                    }, emptyAnswer
                      ? t('graph.previewNoAnswer')
                      : (response === '' ? t('graph.previewReplying') : response))),
                ]);
        }
      }
      return { previewNode, handlePreviewEnter, schedulePreviewHide };
    }

    return { useGraphHoverPreview };
  },
});
