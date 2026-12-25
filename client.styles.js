/**
 * 平铺面板的样式块。
 *
 * 这一块只提供两样东西，不含任何逻辑，因此可以被入口块与视图块共用：
 *   - `CSS`：整张样式表文本，由入口块插进 `<style>` 标签；
 *   - `css`：class 名对照表，避免在组件里写裸字符串；
 *   - `cx`：把若干 class 名拼成一个字符串的小工具。
 *
 * 所有颜色都取自主题 token（`--dsw-*`），因此浅色与深色主题下都成立。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.styles.js')` 取得本块，
 * 因此这里注册的 id 必须是「入口 id + 文件名」。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.styles.js',
  factory() {
    const CSS = [
      /*
       * 所有会话正文（主界面与平铺面板）自带「站酷快乐体」。
       *
       * 字体由 Host 半边的 /split-workspaces-fonts 前缀路由提供（入口 `index.js` 的
       * `registerFontRoutes`）—— 客户端代码块路由只服务 client.*.js，字体文件不是
       * 代码块，所以单独挂一条。字体加载失败时下面的 font-family 会自然退回系统
       * 黑体，不影响任何文字出现。
       *
       * 两个 @font-face 用 unicode-range 分工：中文与全角标点走简体中文子集，
       * 拉丁字母、数字与半角标点走 5KB 的拉丁子集。这样英文/代码里的数字不会被
       * 中文字体里那套更「圆」的拉丁字形拖慢辨识。
       */
      "@font-face{font-family:'SplitWorkspaceKuaile';font-style:normal;font-weight:400;font-display:swap;src:url('/split-workspaces-fonts/zcool-kuaile-chinese-simplified.woff2?v=1') format('woff2');unicode-range:U+2E80-2EFF,U+3000-303F,U+3400-4DBF,U+4E00-9FFF,U+F900-FAFF,U+FE30-FE4F,U+FF00-FFEF,U+20000-2FA1F;}",
      "@font-face{font-family:'SplitWorkspaceKuaile';font-style:normal;font-weight:400;font-display:swap;src:url('/split-workspaces-fonts/zcool-kuaile-latin.woff2?v=1') format('woff2');unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+2074,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD;}",
      /*
       * 工作站点的字体只用在平铺面板的标题、按钮、菜单上（见下面的 .dshSplitWs_root
       * 与 .dshSplitWs_popoverList）。**会话正文保持系统原字体**：正文里已经有一层
       * 独立于面板的字体规则，强行覆盖会把代码块里的中英文混排弄乱，因此不在
       * [data-conversation-content] 上做任何字体设置。
       */
      // 本面板的强调色变量：优先用主题的蓝色强调 token，取不到时退回同色系的静态蓝，
      // 绝不退回 --dsw-alias-brand-primary（它在深色主题里是近白的中性填充色，会白底白字）。
      // 平铺面板的标题、按钮、菜单也用这套字体；会话正文由上面那条全局规则统一负责。
      // 平铺面板根节点必须建立独立层叠上下文：浮窗 z-index 会持续递增，
      // 否则会越界盖住 shell.overlay（删除/重置会话等所有二次确认框）。
      // 锁成 z-index:0 后，浮窗只在面板内部比较层级，确认框始终在面板之上。
      '.dshSplitWs_root{--dshSplitWs-accent:var(--dsw-alias-brand-primary-new-colorprimary-new-color,var(--dsw-static-deepseek-500));--dsw-font-family:"SplitWorkspaceKuaile","ZCOOL KuaiLe","Noto Sans CJK SC","Noto Sans SC","PingFang SC","Microsoft YaHei",system-ui,sans-serif;box-sizing:border-box;position:relative;z-index:0;display:flex;flex-direction:column;height:100%;min-width:0;min-height:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family)}',
      // 任务分派浮窗：绝对定位在面板内，拖动条负责移动，PaneFrame 负责全部会话交互。
      '.dshSplitWs_floatingPane{position:absolute;display:flex;flex-direction:column;border:1px solid rgba(94,231,255,.35);border-radius:14px;background:var(--dsw-alias-bg-layer-1,#0b1422);box-shadow:0 24px 60px rgba(0,0,0,.55),0 0 0 1px rgba(94,231,255,.08);overflow:hidden}',
      // 最上层浮窗：很淡的香槟金细边框，不加外发光，避免抢对话内容的注意力。
      '.dshSplitWs_floatingPaneActive{border-color:rgba(214,197,155,.55);box-shadow:0 0 0 1px rgba(214,197,155,.12),0 24px 60px rgba(0,0,0,.55)}',
      '.dshSplitWs_floatingPaneActive .dshSplitWs_floatingBar{background:linear-gradient(90deg,rgba(214,197,155,.06),rgba(167,139,250,.06));border-bottom-color:rgba(214,197,155,.16)}',
      '.dshSplitWs_floatingPaneActive .dshSplitWs_floatingTitle{color:#e3d8bf}',
      '.dshSplitWs_floatingBar{flex:none;display:flex;align-items:center;gap:8px;height:26px;padding:0 14px 0 12px;background:linear-gradient(90deg,rgba(94,231,255,.12),rgba(167,139,250,.08));border-bottom:1px solid rgba(94,231,255,.16);color:var(--dsw-alias-label-primary,#e7f7ff);font-size:11px;cursor:move;user-select:none;touch-action:none}',
      '.dshSplitWs_floatingTitle{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;letter-spacing:.05em}',
      '.dshSplitWs_floatingClose{flex:none;width:20px;height:20px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary,#8fa8bf);font:inherit;font-size:15px;line-height:18px;cursor:pointer}',
      '.dshSplitWs_floatingClose:hover{background:rgba(255,107,138,.16);color:#ff8aa0}',
      /*
       * 内容层显式建立独立层叠上下文（position + z-index:0）：
       * 平台输入框/滚动区内部可能带很高的 z-index，若这里不隔离，那些元素会直接
       * 跟缩放热区在同一个上下文里比大小，把浮窗底部的热区盖住 —— 表现就是
       * 「左边/右边能拖，底部和左下角拖不动」。
       */
      '.dshSplitWs_floatingBody{position:relative;z-index:0;flex:1;min-height:0;display:flex}',
      '.dshSplitWs_floatingBody .dshSplitWs_pane{flex:1;height:100%;min-height:0;border-radius:0}',
      // 缩放热区：四条边 + 四个角。顶部条本身仍用于移动，只有最上面 5px 是 n 缩放，
      // 左右上角分别让出 12px 给 ne/nw，避免和条上的关闭按钮/标题抢点击。
      // z-index 必须高于内容层（0）一个数量级，否则会被会话视图里的高 z-index 元素吃掉。
      '.dshSplitWs_floatResize{position:absolute;z-index:20;touch-action:none;background:transparent}',
      '.dshSplitWs_floatResize[data-dir=e]{top:14px;right:0;bottom:16px;width:9px;cursor:ew-resize}',
      '.dshSplitWs_floatResize[data-dir=w]{top:14px;left:0;bottom:16px;width:9px;cursor:ew-resize}',
      '.dshSplitWs_floatResize[data-dir=s]{left:16px;right:16px;bottom:0;height:10px;cursor:ns-resize}',
      '.dshSplitWs_floatResize[data-dir=n]{top:0;left:12px;right:12px;height:5px;cursor:ns-resize}',
      '.dshSplitWs_floatResize[data-dir=se]{right:0;bottom:0;width:16px;height:16px;cursor:nwse-resize}',
      '.dshSplitWs_floatResize[data-dir=sw]{left:0;bottom:0;width:16px;height:16px;cursor:nesw-resize}',
      '.dshSplitWs_floatResize[data-dir=ne]{right:0;top:0;width:12px;height:12px;cursor:nesw-resize}',
      '.dshSplitWs_floatResize[data-dir=nw]{left:0;top:0;width:12px;height:12px;cursor:nwse-resize}',
      '.dshSplitWs_floatResize:hover{background:rgba(94,231,255,.22)}',
      '.dshSplitWs_floatResize[data-dir=se]::after{content:"";position:absolute;right:3px;bottom:3px;width:7px;height:7px;border-right:1px solid rgba(94,231,255,.6);border-bottom:1px solid rgba(94,231,255,.6)}',
      '.dshSplitWs_floatResize[data-dir=sw]::after{content:"";position:absolute;left:3px;bottom:3px;width:7px;height:7px;border-left:1px solid rgba(94,231,255,.6);border-bottom:1px solid rgba(94,231,255,.6)}',
      '.dshSplitWs_head{flex:none;display:flex;align-items:flex-end;justify-content:space-between;gap:16px;padding:14px 20px 10px;border-bottom:.5px solid var(--dsw-alias-border-l1)}',
      '[data-platform=darwin] .dshSplitWs_head{padding-top:calc(14px + var(--dsh-frame-top-clearance,0px))}',
      '.dshSplitWs_headMain{min-width:0}',
      '.dshSplitWs_title{margin:0;font-size:16px;font-weight:600;line-height:24px}',
      '.dshSplitWs_headActions{display:flex;align-items:center;gap:8px;flex:none}',
      '.dshSplitWs_headError{flex:none;display:flex;align-items:center;gap:8px;padding:6px 14px 6px 20px;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary);border-bottom:.5px solid var(--dsw-alias-border-l1)}',
      '.dshSplitWs_headErrorText{flex:1;min-width:0;word-break:break-word}',
      '.dshSplitWs_board{flex:1;min-height:0;display:flex;padding:10px;overflow:auto}',
      '.dshSplitWs_boardEmpty{flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:32px;text-align:center;color:var(--dsw-alias-label-secondary)}',
      '.dshSplitWs_boardTree{display:flex;flex:1 1 0;min-width:0;min-height:0}',
      '.dshSplitWs_split{display:flex;flex:1 1 0;min-width:0;min-height:0}',
      '.dshSplitWs_splitRow{flex-direction:row}',
      '.dshSplitWs_splitCol{flex-direction:column}',
      '.dshSplitWs_splitChild{display:flex;flex-basis:0;min-width:0;min-height:0}',
      '.dshSplitWs_splitter{position:relative;flex:none;display:flex;align-items:center;justify-content:center;padding:0;border:0;border-radius:6px;background:transparent;touch-action:none}',
      '.dshSplitWs_splitter[data-dir=row]{width:12px;cursor:col-resize}',
      '.dshSplitWs_splitter[data-dir=col]{height:12px;cursor:row-resize}',
      '.dshSplitWs_splitterLine{display:block;border-radius:999px;background:var(--dsw-alias-border-l2);transition:background .12s ease,transform .12s ease}',
      '.dshSplitWs_splitter[data-dir=row] .dshSplitWs_splitterLine{width:4px;height:34px}',
      '.dshSplitWs_splitter[data-dir=col] .dshSplitWs_splitterLine{height:4px;width:34px}',
      '.dshSplitWs_splitter:hover .dshSplitWs_splitterLine,.dshSplitWs_splitter:focus-visible .dshSplitWs_splitterLine,.dshSplitWs_splitterActive .dshSplitWs_splitterLine{background:var(--dsw-alias-brand-primary);transform:scale(1.08)}',
      '.dshSplitWs_splitter:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      // 窗格本身永远是一圈细边框：焦点只用标题栏表达，不给整块窗格加高亮框。
      '.dshSplitWs_pane{position:relative;flex:1 1 0;min-width:0;display:flex;flex-direction:column;min-height:0;overflow:hidden;border:.5px solid var(--dsw-alias-border-l1);border-radius:16px;background:var(--dsw-alias-bg-layer-1)}',
      // 目标创建后的轻提示：只占一条，不抢对话区高度。
      '.dshSplitWs_paneNotice{flex:none;padding:5px 12px;border-bottom:.5px solid var(--dsw-alias-border-l1);background:color-mix(in srgb,var(--dshSplitWs-accent) 10%,transparent);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px}',
      // 「新建会话 / 新建目标」选择框：覆盖当前窗格，点击遮罩取消。
      '.dshSplitWs_newSessionOverlay{position:absolute;inset:0;z-index:40;display:flex;align-items:center;justify-content:center;padding:18px;background:rgba(3,8,14,.58)}',
      '.dshSplitWs_newSessionBox{width:min(340px,100%);display:flex;flex-direction:column;gap:8px;padding:14px;border:.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2);box-shadow:0 18px 48px rgba(0,0,0,.42)}',
      '.dshSplitWs_newSessionTitle{font-size:13px;font-weight:600;line-height:20px;color:var(--dsw-alias-label-primary)}',
      '.dshSplitWs_newSessionOption{display:flex;flex-direction:column;align-items:flex-start;gap:2px;padding:9px 11px;border:.5px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer}',
      '.dshSplitWs_newSessionOption:hover{border-color:var(--dshSplitWs-accent);background:color-mix(in srgb,var(--dshSplitWs-accent) 8%,var(--dsw-alias-bg-layer-1))}',
      '.dshSplitWs_newSessionOptionLabel{font-size:12.5px;font-weight:600;line-height:18px}',
      '.dshSplitWs_newSessionOptionHint{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}',
      '.dshSplitWs_newSessionCancel{align-self:flex-end;padding:4px 8px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}',
      '.dshSplitWs_newSessionCancel:hover{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}',
      // 标题栏是**拖动交换位置**的把手：光标是「抓住」，触摸拖动不被浏览器的滚动手势抢走。
      // 里面的文字不参与选择（见下面 wsName/wsPath 那条），否则拖动会顺手拖出一段选区。
      '.dshSplitWs_paneHead{flex:none;display:flex;align-items:center;gap:6px;padding:6px 6px 6px 12px;border-bottom:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-base);cursor:grab;touch-action:none}',
      // 拖动交换位置的两个视觉状态，都只加在窗格自己身上（不动标题栏配色）：
      //   - 被搬动的那一格淡下去，表示「它正被拎着走」；
      //   - 松手会落在的那一格亮一圈强调色，让人在松手前就知道会换到哪儿。
      // 圈用**纯强调色**，不掺透明度：离线测试按 WCAG 的「非文字 3:1」逐主题算过 ——
      // 强调色对棋盘底色是 4.2:1（浅色）/ 5.4:1（深色）；掺到 45% 之后浅色主题下只剩
      // 1.6:1，白底上一圈淡蓝等于没画。
      '.dshSplitWs_pane[data-dragging=true]{opacity:.6}',
      '.dshSplitWs_pane[data-drop=true]{border-color:var(--dshSplitWs-accent);box-shadow:0 0 0 2px var(--dshSplitWs-accent)}',
      // 焦点窗格：整条标题栏是**蓝色渐变 + 白字**。
      //
      // 两个细节都是踩过坑之后定下来的：
      //   1. 底色必须用蓝色强调 token，不能用 --dsw-alias-brand-primary（深色主题里它是近白
      //      的中性填充色，配白字就是白底白字）；
      //   2. 渐变两端由强调色与静态黑 token 混出来，把蓝压深一些，白字在整条渐变上的
      //      对比度都稳在 4.5:1 以上（纯 #5686fe 配白字只有 3.3:1，偏糊）。
      '.dshSplitWs_pane[data-active=true] .dshSplitWs_paneHead{border-bottom-color:transparent;background:linear-gradient(90deg,color-mix(in srgb,var(--dshSplitWs-accent) 62%,var(--dsw-static-neutral-1000)) 0%,color-mix(in srgb,var(--dshSplitWs-accent) 74%,var(--dsw-static-neutral-1000)) 55%,color-mix(in srgb,var(--dshSplitWs-accent) 84%,var(--dsw-static-neutral-1000)) 100%);color:var(--dsw-static-neutral-00)}',
      '.dshSplitWs_pane[data-dragging=true] .dshSplitWs_paneHead{cursor:grabbing}',
      // 标题栏上的文字（工作区名与路径）不参与选择：整条标题栏都是拖动把手，
      // 能选中就意味着「按住标题栏拖」会先拖出一段蓝色选区，看着像界面坏了。
      // 路径在侧边栏与「添加工作区」菜单里都能选中复制，不差标题栏这一处。
      '.dshSplitWs_paneHeading{flex:1;min-width:0;display:flex;flex-direction:column;gap:0;user-select:none}',
      '.dshSplitWs_wsName{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;font-weight:600;line-height:18px}',
      '.dshSplitWs_wsPath{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}',
      // 标题栏里的文字只继承标题栏的颜色（白），明细信息靠透明度拉开层次，
      // 不在这里写死颜色，所以以后改标题栏配色只需改上面那一条。
      '.dshSplitWs_pane[data-active=true] .dshSplitWs_wsName{color:inherit}',
      '.dshSplitWs_pane[data-active=true] .dshSplitWs_wsPath{color:inherit;opacity:.8}',
      '.dshSplitWs_paneBody{position:relative;flex:1;min-height:0;display:flex;flex-direction:column}',
      // 窗格自己的会话视图标签栏。壳与内容都显式撑满：标签栏出现/消失时只有
      // 上方多一条固定高度的条，对话内容仍然吃到剩余高度，不会因为外层多包两层
      // div 就把高度算丢。没有额外视图插件时标签栏不渲染，壳本身只是透明布局层。
      '.dshSplitWs_paneViewShell{flex:1;min-height:0;display:flex;flex-direction:column}',
      '.dshSplitWs_paneViewTabs{flex:none;display:flex;align-items:center;gap:18px;padding:0 12px 0 12px;border-bottom:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);overflow-x:auto;overflow-y:hidden;scrollbar-width:none}',
      '.dshSplitWs_paneViewTabs::-webkit-scrollbar{display:none}',
      '.dshSplitWs_paneViewTabList{flex:none;display:flex;align-items:center;gap:18px}',
      /* 轮次导航：标签栏右侧的一排小方框，一个方框代表一轮问答 */
      '.dshSplitWs_turnRailWrap{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:2px;margin-left:auto;padding-left:8px}',
      '.dshSplitWs_turnRailArrow{flex:none;width:14px;height:18px;padding:0;border:0;border-radius:3px;background:transparent;color:#c3d2db;font-size:14px;line-height:1;cursor:pointer;opacity:.9}',
      '.dshSplitWs_turnRailArrow:hover{opacity:1;background:var(--dsw-alias-bg-layer-2)}',
      /* 回合计数：当前 / 总数。等宽数字，避免位数变化时抖动。 */
      '.dshSplitWs_turnRailCount{flex:none;padding:0 4px;font-size:10px;line-height:18px;color:var(--sw-muted,#7c98b3);font-variant-numeric:tabular-nums;white-space:nowrap;letter-spacing:.2px}',
      '.dshSplitWs_turnRailCountPinned{color:#5ee7ff}',
      '.dshSplitWs_turnRail{flex:1 1 auto;min-width:0;display:flex;align-items:center;gap:6px;margin-left:auto;padding-right:6px;justify-content:flex-start;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;scroll-behavior:smooth}',
      '.dshSplitWs_turnRail::-webkit-scrollbar{display:none}',
      '.dshSplitWs_turnRailMark{position:relative;flex:none;width:14px;height:18px;padding:0;border:1px solid #9fb2bf;border-radius:2px;background:#e9eef2;color:#4a5a66;opacity:1;cursor:pointer;overflow:hidden;transition:opacity .12s ease,transform .12s ease,border-color .12s ease}',
      /* 纸上的三条字线 */
      '.dshSplitWs_turnRailMark::before{content:"";position:absolute;left:2px;right:2px;top:4px;height:.5px;background:currentColor;opacity:.6;box-shadow:0 4px 0 currentColor}',
      /* 右上折角 */
      '.dshSplitWs_turnRailMark::after{content:"";position:absolute;top:-1px;right:-1px;width:5px;height:5px;background:#1b2128;border-left:1px solid #9fb2bf;border-bottom:1px solid #9fb2bf}',
      '.dshSplitWs_turnRailMark:hover{transform:translateY(-1px);border-color:#5ee7ff}',
      /*
       * 只有自定义轮次栏真的显示时才隐藏平台的「加载更早」。
       *
       * 那条按钮是 DSH 唯一的「加载更早」入口（没有滚动自动加载），所以
       * 补丁没打、只有一轮、或者正在 settling 时必须留着它 —— 无条件隐藏
       * 会让这几种情况彻底无法加载更早的历史。
       */
      '.dshSplitWs_paneViewContent[data-turnrail="ready"] [class*="_older"]{display:none}',
      /*
       * 隐藏 DSH 自带的竖向回合轨道。
       *
       * 它在会话右侧固定 `right:12px`、宽 28px，内部每轮一个 `_mark`
       * （`height:10px`，看着就是一列小刻度）。平铺窗格里我们已经有一条
       * 横向回合轨道（方框 + 计数 + `»` 跳最新），两条并存既重复又占宽。
       *
       * 只针对 `_marks`，**不要**去匹配它的父级 `_frame`：全库有 8 个
       * 不同的 `_frame` 类，`:has(_frame)` 会误伤外层容器，把整块会话
       * 变空白（踩过一次）。`_marks` 全库只有这一个，安全。
       */
      '.dshSplitWs_paneViewContent [class*="_marks"]{display:none}',
      /* 未加载：灰 */
      '.dshSplitWs_turnRailMarkUnloaded{background:#8d99a1;border-style:dashed;border-color:#6f7b83;color:#e6edf1;opacity:.9}',
      /* 最后一个：蓝 */
      '.dshSplitWs_turnRailMarkLast{background:var(--dsw-alias-state-business-primary,#2f7fd1);border-color:var(--dsw-alias-state-business-primary,#2f7fd1);color:var(--dsw-static-neutral-00)}',
      /* 选中：不画红框，改为「笔下写字」的小动画 */
      '.dshSplitWs_turnRailMarkSelected{border-color:#5ee7ff}',
      /* 选中的纸片：一条线从左往右「写」出来 */
      '.dshSplitWs_turnRailMarkSelected::before{animation:dshSplitWsWriteLine 1.3s ease-in-out infinite;transform-origin:left center}',
      /* 笔尖：一个小点在纸上从左移到右 */
      '.dshSplitWs_turnRailMarkSelected::after{content:"";display:block;position:absolute;top:5px;left:1px;width:4px;height:4px;border-radius:2px;background:#1d3b47;border:0;box-shadow:0 0 0 .5px rgba(29,59,71,.35);animation:dshSplitWsWritePen 1.3s ease-in-out infinite}',
      '.dshSplitWs_paneViewTab{flex:none;position:relative;padding:6px 0 8px;border:0;border-radius:0;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;font-weight:500;line-height:16px;white-space:nowrap;cursor:pointer}',
      '.dshSplitWs_paneViewTab:hover{color:var(--dsw-alias-label-primary)}',
      // 选中态与主对话 header 的标签一致：底部一条 2px 的主题强调色。
      '.dshSplitWs_paneViewTab::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:2px;border-radius:2px;background:transparent}',
      '.dshSplitWs_paneViewTabActive{color:var(--dsw-alias-state-business-primary)}',
      '.dshSplitWs_paneViewTabActive::after{background:var(--dsw-alias-state-business-primary)}',
      '.dshSplitWs_paneViewTab:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;border-radius:4px}',
      '.dshSplitWs_paneViewContent{flex:1;min-height:0;display:flex;flex-direction:column}',
      '.dshSplitWs_paneEmpty{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:24px;text-align:center;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}',
      '.dshSplitWs_paneError{flex:none;padding:6px 12px;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary);border-bottom:.5px solid var(--dsw-alias-border-l1)}',
      '.dshSplitWs_button{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;cursor:pointer}',
      '.dshSplitWs_button:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}',
      '.dshSplitWs_button:disabled{opacity:.55;cursor:default}',
      '.dshSplitWs_button:focus-visible,.dshSplitWs_trigger:focus-visible,.dshSplitWs_iconButton:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      // 保存按钮现在是一个图标按钮：尺寸交给 `.dshSplitWs_iconButton`，这里只补状态色。
      '.dshSplitWs_saveLayout{min-width:0;justify-content:center}',
      '.dshSplitWs_saveLayout[data-state=saved]{color:var(--dsw-alias-state-success-primary)}',
      '.dshSplitWs_saveSpinner{animation:dshSplitWsSpin .9s linear infinite}',
      '.dshSplitWs_primary{background:var(--dsw-alias-brand-primary);border-color:transparent;color:var(--dsw-alias-bg-base)}',
      '.dshSplitWs_primary:hover:not(:disabled){background:var(--dsw-alias-brand-primary)}',
      '.dshSplitWs_iconButton{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}',
      '.dshSplitWs_iconButton:hover:not(:disabled){background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}',
      '.dshSplitWs_iconButton:disabled{opacity:.5;cursor:default}',
      '.dshSplitWs_iconButtonOpen{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      // 焦点标题栏上的按钮（图标按钮，以及下面同款的模式/会话下拉触发器）：文字与图标
      // 只继承标题栏的白，底色则一律**黑色压深**。
      //
      // 这里换过一次方向，原因值得留档：原先 hover/展开的底色是拿 `currentColor` 调淡 ——
      // 在焦点标题栏上 currentColor 就是白，于是「白 24% 压出来的浅灰蓝底」配白字实测只有
      // 3.5:1，看着就是一块灰底、字糊在上面。改成黑底后同一处白字分别是 11.2:1（hover）
      // 与 21:1（展开），而 hover（黑 50%，底仍透出一点蓝）与展开（纯黑，最实）也分得开。
      '.dshSplitWs_pane[data-active=true] .dshSplitWs_iconButton{color:inherit;opacity:.9}',
      '.dshSplitWs_pane[data-active=true] .dshSplitWs_iconButton:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-static-neutral-1000) 50%,transparent);color:inherit;opacity:1}',
      '.dshSplitWs_pane[data-active=true] .dshSplitWs_iconButton:disabled{color:inherit;opacity:.45}',
      '.dshSplitWs_pane[data-active=true] .dshSplitWs_iconButtonOpen{background:var(--dsw-static-neutral-1000);color:inherit;opacity:1}',
      '.dshSplitWs_popover{position:relative;display:inline-flex}',
      '.dshSplitWs_trigger{display:inline-flex;align-items:center;gap:6px;max-width:100%;height:26px;padding:0 8px;border:.5px solid transparent;border-radius:7px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12.5px;cursor:pointer}',
      '.dshSplitWs_trigger:hover:not(:disabled){background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}',
      '.dshSplitWs_trigger:disabled{opacity:.5;cursor:default}',
      '.dshSplitWs_triggerOpen{border-color:var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}',
      '.dshSplitWs_triggerLabel{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      // 浮窗标题栏里的会话名：只读，长得像触发器但没有下拉与点击。
      '.dshSplitWs_sessionLabel{display:inline-flex;align-items:center;max-width:190px;height:26px;padding:0 6px;color:var(--dsw-alias-label-secondary);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      // 焦点标题栏里的模式/会话触发器：同样只继承标题栏颜色（黑底白字，见上面那段说明），
      // 键盘焦点圈也改成 currentColor 才看得见。
      '.dshSplitWs_pane[data-active=true] .dshSplitWs_trigger{color:inherit;opacity:.9}',
      '.dshSplitWs_pane[data-active=true] .dshSplitWs_trigger:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-static-neutral-1000) 50%,transparent);color:inherit;opacity:1}',
      '.dshSplitWs_pane[data-active=true] .dshSplitWs_triggerOpen{border-color:transparent;background:var(--dsw-static-neutral-1000);color:inherit;opacity:1}',
      '.dshSplitWs_pane[data-active=true] .dshSplitWs_trigger:disabled{color:inherit;opacity:.45}',
      '.dshSplitWs_pane[data-active=true] .dshSplitWs_trigger:focus-visible,.dshSplitWs_pane[data-active=true] .dshSplitWs_iconButton:focus-visible{outline-color:currentColor}',
      // 弹出菜单的**面板底色**：用「抬升表面」那支 token（深色主题 #2c2c2e / 浅色主题 #fff），
      // 不用 --dsw-alias-bg-overlay —— 它在深色主题里是 #61666b 的中灰，白字压上去糊成一片，
      // 次要文字（「当前」「当前会话已开始…」）更是只有 3.3:1，用户反馈就是「灰得看不清字」。
      /*
       * 弹出菜单 portal 到 body 后用 fixed 定位，由 client.menu.js 按触发器位置计算
       * top/left；这里只留「不超出视口」的兜底尺寸。原来的 absolute + 窗格
       * `overflow:hidden` 会在窄窗格里把菜单裁掉。
       */
      // 菜单 portal 在 document.body 下，不在 .dshSplitWs_root 的继承链里，字体要单独声明。
      '.dshSplitWs_popoverList{--dsw-font-family:"SplitWorkspaceKuaile","ZCOOL KuaiLe","Noto Sans CJK SC","Noto Sans SC","PingFang SC","Microsoft YaHei",system-ui,sans-serif;position:fixed;top:0;left:0;z-index:1000;min-width:min(240px,calc(100vw - 16px));max-width:min(420px,calc(100vw - 16px));max-height:min(340px,calc(100vh - 16px));overflow-y:auto;padding:4px;border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-2);box-shadow:0 12px 32px rgba(0,0,0,.28);font-family:var(--dsw-font-family)}',
      '.dshSplitWs_menuItem{display:flex;align-items:center;gap:8px;width:100%;padding:7px 8px;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;line-height:18px;text-align:left;cursor:pointer}',
      // 菜单项 hover：底色不能再用 bg-layer-2（那正是面板自己的底色，压上去等于没反应），
      // 改成拿 currentColor 调淡 —— 深色主题下是白字提亮、浅色主题下是黑字压暗，两种主题都看得见。
      '.dshSplitWs_menuItem:hover{background:color-mix(in srgb,currentColor 8%,transparent)}',
      '.dshSplitWs_menuItemActive{color:var(--dsw-alias-brand-primary)}',
      '.dshSplitWs_menuItemLabel{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshSplitWs_menuItemHint{flex:none;font-size:11px;color:var(--dsw-alias-label-secondary)}',
      '.dshSplitWs_menuItemCheck{flex:none;width:14px;height:14px;display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-brand-primary)}',
      // 「一行两件事」的菜单行（会话列表：左边切过去、右边删掉它）。
      // 行容器只负责并排；`menuItem` 在行里改成「吃掉剩余宽度」，否则它自带的
      // width:100% 会把删除按钮挤出可视区。
      '.dshSplitWs_menuRow{display:flex;align-items:center;gap:2px}',
      '.dshSplitWs_menuRow .dshSplitWs_menuItem{flex:1 1 auto;width:auto;min-width:0}',
      // 删除按钮：平时是次要文字色（不抢会话名），悬停才亮成错误色 —— 破坏性动作的
      // 颜色要在「准备按下去」时出现，而不是让一整列红图标把菜单变成警告牌。
      // 底色与 menuItem 同一套算法（currentColor 调淡），两种主题都看得见。
      '.dshSplitWs_menuDelete{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}',
      '.dshSplitWs_menuDelete:hover{background:color-mix(in srgb,currentColor 8%,transparent);color:var(--dsw-alias-state-error-primary)}',
      '.dshSplitWs_menuDelete:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.dshSplitWs_menuNote{padding:7px 8px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}',
      // 技能勾选行：比普通菜单行高一点，因为要排两行（名字 + 描述）。
      // 勾选位复用 menuItemCheck，所以和 MCP 那几行看起来是同一套多选控件。
      '.dshSplitWs_skillRow{display:flex;align-items:flex-start;gap:8px;width:100%;padding:7px 8px;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer}',
      '.dshSplitWs_skillRow:hover{background:color-mix(in srgb,currentColor 8%,transparent)}',
      '.dshSplitWs_skillRow:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-1px}',
      '.dshSplitWs_skillRow .dshSplitWs_menuItemCheck{margin-top:2px}',
      '.dshSplitWs_skillText{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}',
      '.dshSplitWs_skillName{font-size:12.5px;line-height:18px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshSplitWs_skillDesc{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}',
      '.dshSplitWs_glyph{display:block}',
      // ── 顶部模式切换（平铺 / 设计）──
      // 两个互斥选项的段控件。选中项用强调色底 + 白字，未选中是透明的次要文字。
      // 底色用 --dshSplitWs-accent（见文件头），不用 --dsw-alias-brand-primary ——
      // 后者在深色主题里是近白填充色，配白字会白底白字。
      '.dshSplitWs_modes{display:inline-flex;align-items:center;gap:2px;padding:2px;border-radius:8px;background:var(--dsw-alias-bg-layer-2)}',
      '.dshSplitWs_mode{padding:4px 10px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12.5px;line-height:18px;cursor:pointer;white-space:nowrap}',
      '.dshSplitWs_mode:hover{color:var(--dsw-alias-label-primary)}',
      '.dshSplitWs_mode[aria-pressed=true]{background:var(--dshSplitWs-accent);color:var(--dsw-static-neutral-00)}',
      '.dshSplitWs_mode:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      // ── 自动加速开关（模式切换左侧，左右滑动的 iOS 式开关）──
      '.dshSplitWs_accelerateSwitch{display:inline-flex;align-items:center;gap:6px;flex:none;padding:2px 4px;border:0;border-radius:4px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap}',
      '.dshSplitWs_accelerateSwitch:hover:not(:disabled){color:var(--dsw-alias-label-primary)}',
      '.dshSplitWs_accelerateSwitch:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.dshSplitWs_accelerateSwitch:disabled{opacity:.55;cursor:default}',
      '.dshSplitWs_accelerateTrack{position:relative;display:inline-block;width:28px;height:16px;flex:none;border-radius:999px;background:var(--dsw-alias-bg-layer-2);box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l2);transition:background .16s ease}',
      '.dshSplitWs_accelerateTrackOn{background:var(--dshSplitWs-accent);box-shadow:inset 0 0 0 .5px transparent}',
      '.dshSplitWs_accelerateThumb{position:absolute;left:2px;top:2px;width:12px;height:12px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.35);transition:transform .16s ease}',
      '.dshSplitWs_accelerateTrackOn .dshSplitWs_accelerateThumb{transform:translateX(12px)}',
      '.dshSplitWs_accelerateLabel{font-size:12px;line-height:18px}',
      '.dshSplitWs_memoryUsage{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);white-space:nowrap;font-variant-numeric:tabular-nums}',
      // ── 设计模式：委派图 ──
      // 画布左下角的一行自诊断：构建标记 / 关系数 / 会话数 / 同步状态。
      '.dshSplitWs_graphDiagnostic{position:sticky;left:0;bottom:0;display:inline-block;margin:6px 0 0 4px;padding:2px 8px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;white-space:nowrap}',
      '.dshSplitWs_graphWrap{flex:1;min-height:0;display:flex;flex-direction:column}',
      '.dshSplitWs_graphBar{flex:none;display:flex;align-items:center;gap:12px;padding:8px 20px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);border-bottom:.5px solid var(--dsw-alias-border-l1)}',
      /* 左侧入口组：视频与图片编辑并排。auto 外边距放在组上，不能放在单个按钮上。 */
      '.dshSplitWs_graphActions{display:flex;flex:none;align-items:center;gap:8px;margin-right:auto}',
      '.dshSplitWs_graphVideoButton{flex:none;display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 12px;border:.5px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;cursor:pointer;white-space:nowrap}',
      '.dshSplitWs_graphVideoButton:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-brand-primary)}',
      '.dshSplitWs_graphVideoButton:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}',
      '.dshSplitWs_graphVideoButton:disabled{opacity:.5;cursor:not-allowed}',
      '.dshSplitWs_graphVideoIcon{display:inline-flex;flex:none;align-items:center;color:var(--dsw-alias-brand-primary)}',
      '.dshSplitWs_graphReject{flex:none;color:var(--dsw-alias-state-error-primary)}',
      '.dshSplitWs_graphDegraded{flex:none;color:var(--dsw-alias-state-warning-primary,#b8860b)}',
      // 左右两块：左边是二级会话选择器（固定宽），右边是画布（吃掉剩余宽度）。
      '.dshSplitWs_graphBody{position:relative;flex:1;min-height:0;display:flex}',
      /*
       * 画布右侧栏：便签墙（上）+ 活动流（下）。
       *
       * 固定宽度、独立滚动，画布自己 flex:1 收窄；不需要重算图布局。
       * 窄屏（<1100px）直接隐藏：这块是「顺手看」的信息，不该挤压画布。
       */
      '.dshSplitWs_railWrap{flex:none;display:flex;min-height:0;position:relative;box-sizing:border-box}',
      '.dshSplitWs_railResize{flex:none;width:7px;cursor:col-resize;position:relative;background:transparent}',
      '.dshSplitWs_railResize::after{content:"";position:absolute;left:3px;top:0;bottom:0;width:1px;background:var(--sw-line,rgba(94,231,255,.18));transition:background .12s ease,box-shadow .12s ease}',
      '.dshSplitWs_railResize:hover::after,.dshSplitWs_railResizing .dshSplitWs_railResize::after{background:var(--sw-neon,#5ee7ff);box-shadow:0 0 6px rgba(94,231,255,.7)}',
      '.dshSplitWs_railResizing{cursor:col-resize}',
      '.dshSplitWs_rail{flex:1 1 auto;min-width:0;min-height:0;display:flex;flex-direction:row-reverse;box-sizing:border-box;border-left:.5px solid var(--sw-line,var(--dsw-alias-border-l1));background:linear-gradient(180deg,rgba(10,18,32,.72),rgba(6,10,18,.6));overflow:hidden}',
      '.dshSplitWs_railSection{display:flex;flex-direction:column;min-height:0;gap:4px;padding:8px;box-sizing:border-box}',
      '.dshSplitWs_railNotes{flex:1 1 auto;min-height:0;overflow:hidden}',
      /*
       * 实时面板：做成一张**真实的档案卡片**。
       *
       *   1. 纸张：米黄底色 + SVG 噪点纹理（不是纯色块），上沿内侧有一道纸边阴影；
       *   2. 页签：像贴在卡片上沿的索引标签，轻微倾斜、手写体标题，选中的那张更高、
       *      颜色更浅，和纸面同色相接；
       *   3. 左侧两个装订孔，正文用宋体，标签用插件自带的快乐体（手写感）。
       *
       * 这些细节的意义不是装饰：一眼看上去像"一张纸"，而不是"一个深色面板"。
       */
      /* 纸边：顶部一道内侧阴影，像纸被压在桌面上 */
      /* 左侧两个装订孔 */
      /* 外层容器：纸卡 + 铁环层（铁环在遮罩之外，才能压在孔上） */
      /*
       * 翻页动效：改成「掀纸」而不是「转板」。
       *
       * 3D 旋转无论如何调，看起来都是一块刚性平面在转；真实翻页的柔性来自纸张
       * 被卷起来的过程 —— 右边缘先离面、折痕向前推进、纸面只剩一条越来越窄的弧边。
       * 这里用 clip-path 画这条弧边（不是直线剪裁），配合一道跟着折痕走的软阴影。
       */
      /*
       * 斜向掀纸：折痕不是一条竖线，而是从右下角斜着往上推进 ——
       * 上沿比下沿慢，所以边缘天然是斜的；每条边还带一点外凸，避免变成直角切。
       */
      /*
       * 斜向掀纸：折痕从右下角斜着往上推进。上沿始终落后下沿一截，
       * 每条边带一点外凸，避免变成直角切。
       *
       * 关键帧每 10% 一个，配合 linear 缓动 —— 如果用少数几个关键帧 + 
       * cubic-bezier，浏览器会在**每一段**都重新做一次缓入缓出，看起来就是
       * 中途顿一下。密关键帧 + linear 才是一条连续的减速曲线。
       */
      /*
       * 封面：深色布面精装 + 一圈金线，合上时用 clip-path 从左向右铺开（1s），
       * 打开时反向收起。合上后整块只显示它自己。
       */
      /*
       * 合上/打开也是"翻纸"：封面的前缘是一条弧边（不是直边），上沿落后于下沿，
       * 1 秒推进；打开时反向。动画只由点击触发（data-anim），加载时不重放。
       */
      /* 花边：双层金线 + 四角角花 */
      '.dshSplitWs_coverFrame{position:absolute;inset:16px;border:1px solid rgba(216,196,150,.42);border-radius:2px;pointer-events:none}',
      '.dshSplitWs_coverFrame::after{content:"";position:absolute;inset:5px;border:1px solid rgba(216,196,150,.2);border-radius:1px}',
      '.dshSplitWs_coverCorner{position:absolute;width:18px;height:18px;border:1px solid rgba(216,196,150,.85)}',
      '.dshSplitWs_coverCorner[data-corner=tl]{left:-5px;top:-5px;border-right:0;border-bottom:0;border-radius:3px 0 0 0}',
      '.dshSplitWs_coverCorner[data-corner=tr]{right:-5px;top:-5px;border-left:0;border-bottom:0;border-radius:0 3px 0 0}',
      '.dshSplitWs_coverCorner[data-corner=bl]{left:-5px;bottom:-5px;border-right:0;border-top:0;border-radius:0 0 0 3px}',
      '.dshSplitWs_coverCorner[data-corner=br]{right:-5px;bottom:-5px;border-left:0;border-top:0;border-radius:0 0 3px 0}',
      /* 标题匾：深色内凹 + 金线框，像书脊上的烫金铭牌 */
      '.dshSplitWs_coverPlaque{position:relative;display:flex;flex-direction:column;align-items:center;gap:8px;padding:20px 30px;border:1px solid rgba(216,196,150,.5);border-radius:2px;background:linear-gradient(180deg,rgba(10,16,20,.55),rgba(10,16,20,.25));box-shadow:0 1px 0 rgba(255,255,255,.06) inset,0 6px 18px -10px rgba(0,0,0,.8)}',
      '.dshSplitWs_coverPlaque::before{content:"";position:absolute;inset:4px;border:1px solid rgba(216,196,150,.2);border-radius:1px;pointer-events:none}',
      '.dshSplitWs_coverRule{width:54px;height:1px;background:linear-gradient(90deg,transparent,rgba(216,196,150,.75),transparent)}',
      /* 布面纹理 + 书脊阴影 + 金线边框 */
      /*
       * 旧页飞走：像把这一页撕下来扔掉。
       *   0%   盖在原处；
       *   9%   轻轻抬起：离面一点、边缘投影变深（撕起的瞬间）；
       *   100% 加速甩出画面并旋转、缩小、淡出，下面就是新页。
       * 方向由 data-dir 决定（左/右随机）。
       */
      /*
       * 合上/打开：封面页绕**左侧书脊**做 3D 旋转（不是擦除）。
       *
       * 关键在 transform-origin 在左边 + 外层的 perspective：翻动时封面页会绕书脊
       * 转出平面，右边先离面、阴影从书脊一侧铺开，看起来就是一本硬皮书合上。
       * 用 transition 而不是 keyframes：两个方向都平滑，页面加载也不会重放。
       */
      /* 反向：整层镜像，就是从左往右掀 */
      /* 纸上的内容：反向翻页时整层被镜像，这里再镜像回来，文字才可读 */
      /* 折痕阴影：跟着弧边移动的软阴影，纸卷起来时投下的那一道 */
      /*
       * 纸的厚度：折痕处压一条 10px 的窄带 —— 先一道亮边（纸的裁切面受光），
       * 再过渡到暗部（纸叠起来的阴影侧）。跟折痕同步移动、同步倾斜。
       */
      /* 反翻：新页自己从折起状态展开（正翻的倒放） */
      /*
       * 金属铁环：每 62px 一个，亮边 + 暗边形成金属高光，中心留空。
       * 单独一层是因为纸卡本身被遮罩挖了孔，伪元素会被一起挖掉。
       */
      /*
       * 线圈：SVG 画的连续螺旋（每 16px 一个 C 形回环），深色主笔 + 高光副笔，
       * 比一圈圈同心圆更像真实的线圈本。
       */
      /*
       * 线圈：沿纸张**上沿**横向排布的螺旋（每个 16px 一道拱形回环），
       * 深色主笔 + 浅色高光，像顶装式线圈本。
       */
      /*
       * 线圈：左侧竖向排列，每个环是横向的"e"形（开口朝右、带一段引线），
       * 节距 14px，深色主笔 + 浅色高光，接近真实线圈本的侧面。
       */
      /* 索引标签：贴在纸沿上，轻微倾斜，手写体 */
      /* 索引标签：上沿深色切边 + 底部厚度高光 + 三个一组的手剪宽高差 */
      /*
       * 书签：从纸张上沿垂下来的一条纸带，底端剪出倒三角缺口（书签的经典形状）；
       * 选中的那条更长更亮，像被抽出来一截。
       */
      /* 纸面：横格线 + 左侧留出装订孔的位置 */
      /*
       * 合上/打开按钮：CSS 画的小书 —— 左边一条书脊、右边一页纸。
       * 合上时右页变成实心封面，一眼能看出当前是"关着"。
       */
      /* 小标签做成手写批注的样子：手写体 + 一条短横线 */
      /*
       * Markdown 在纸上：墨色文字、暖色分隔线、代码块用稍深的纸色块。
       */
      '.dshSplitWs_railFeed{flex:1 1 0;min-height:64px}',
      '.dshSplitWs_railHead{flex:none;display:flex;align-items:center;gap:6px;padding:2px 2px 4px}',
      '.dshSplitWs_railTitle{font-size:11.5px;letter-spacing:.1em;color:var(--sw-muted,#7c98b3);flex:1 1 auto}',
      '.dshSplitWs_railCount{font-size:10.5px;color:var(--sw-muted,#7c98b3);font-variant-numeric:tabular-nums}',
      /* 便签标题栏的颜色筛选：默认全部，点圆点只看这个颜色 */
      '.dshSplitWs_railFilters{display:flex;align-items:center;gap:4px;margin-left:2px}',
      '.dshSplitWs_railFilterDot{width:11px;height:11px;padding:0;border:1px solid rgba(255,255,255,.16);border-radius:50%;cursor:pointer;opacity:.7;transition:opacity .12s ease,transform .12s ease,box-shadow .12s ease}',
      '.dshSplitWs_railFilterDot:hover{opacity:1;transform:scale(1.15)}',
      '.dshSplitWs_railFilterDot[data-active=true]{opacity:1;transform:scale(1.1);box-shadow:0 0 0 2px rgba(255,255,255,.55)}',
      '.dshSplitWs_railFilterDot[data-color=yellow]{background:#ffd83d}',
      '.dshSplitWs_railFilterDot[data-color=pink]{background:#ff9ec4}',
      '.dshSplitWs_railFilterDot[data-color=blue]{background:#7cc4ff}',
      '.dshSplitWs_railFilterDot[data-color=green]{background:#8fe07a}',
      /* 「全部」也是一个圆点：四色饼环，代表所有颜色 */
      '.dshSplitWs_railFilterDot[data-color=all]{background:conic-gradient(#ffd83d 0 25%,#ff9ec4 0 50%,#7cc4ff 0 75%,#8fe07a 0 100%);border-color:rgba(0,0,0,.35)}',
      '.dshSplitWs_railAdd{flex:none;height:20px;padding:0 8px;border:.5px solid rgba(94,231,255,.35);border-radius:999px;background:rgba(94,231,255,.1);color:#bdefff;font:inherit;font-size:10.5px;cursor:pointer}',
      '.dshSplitWs_railAdd:hover:not(:disabled){background:rgba(94,231,255,.2)}',
      /*
       * 图标栏常驻右栏最左侧：展开时在内容左边，收起时就是整条右栏。
       * 宽度 48px 是「图标 32px + 两侧留白」的量出来的，窄了 emoji 会被裁切。
       */
      '.dshSplitWs_railIcons{flex:none;width:42px;align-self:stretch;display:flex;flex-direction:column;align-items:center;gap:6px;padding:10px 0;border-left:.5px solid var(--sw-line,rgba(94,231,255,.14))}',
      '.dshSplitWs_railIcon{flex:none;width:30px;height:30px;padding:0;display:flex;align-items:center;justify-content:center;border:.5px solid transparent;border-radius:8px;background:transparent;color:var(--sw-muted,#7c98b3);font-size:16px;line-height:1;cursor:pointer;transition:background .12s ease,color .12s ease,border-color .12s ease}',
      '.dshSplitWs_railIcon:hover{color:#dff4ff;background:rgba(94,231,255,.10)}',
      '.dshSplitWs_railIcon[data-active="true"]{color:var(--sw-neon,#5ee7ff);border-color:rgba(94,231,255,.35);background:rgba(94,231,255,.12)}',
      /* 内容区：占满图标栏右侧的剩余宽度，自己管滚动。 */
      '.dshSplitWs_railPanel{flex:1 1 auto;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden}',
      /* 收起态：整条右栏就是图标栏，去掉内边距让图标居中对齐。 */
      '.dshSplitWs_railCollapsed{flex:none;width:42px}',
      /* ── 目标墙：总目标卡片 + 树形阶段/执行目标 ───────────────────── */
      '.dshSplitWs_goalWall{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;gap:10px;padding:10px;overflow:hidden;box-sizing:border-box}',
      '.dshSplitWs_goalHead{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px}',
      /*
       * 工作区下拉：`color-scheme: dark` 让浏览器用深色渲染原生下拉面板，
       * 再显式给 option 指定底色 —— 不然展开的列表是一整片刺眼的浅灰。
       */
      '.dshSplitWs_goalWsSelect{flex:1 1 auto;min-width:0;padding:4px 8px;border:.5px solid rgba(94,231,255,.26);border-radius:7px;background:rgba(10,18,30,.9);color:#cfe4f5;font:inherit;font-size:11.5px;line-height:1.4;cursor:pointer;outline:none;color-scheme:dark;transition:border-color .12s ease,background .12s ease}',
      '.dshSplitWs_goalWsSelect:hover{border-color:rgba(94,231,255,.5);background:rgba(14,24,38,.95)}',
      '.dshSplitWs_goalWsSelect:focus{border-color:rgba(94,231,255,.65);box-shadow:0 0 0 2px rgba(94,231,255,.12)}',
      '.dshSplitWs_goalWsSelect option{background:#101923;color:#cfe4f5;padding:4px 8px}',
      '.dshSplitWs_goalWsSelect option:checked{background:#1b3a4d;color:#eaf6ff}',
      '.dshSplitWs_goalTitle{flex:none;font-size:15px;font-weight:700;letter-spacing:.3px;color:#dff4ff}',
      '.dshSplitWs_goalError{flex:none;font-size:11px;line-height:1.4;color:#ff8f8f;overflow-wrap:anywhere}',
      '.dshSplitWs_goalEmpty{flex:1 1 auto;display:flex;align-items:center;justify-content:center;font-size:12px;color:var(--sw-muted,#7c98b3)}',

      /* 总目标：左侧一条强调竖线，和下面的树区分开。 */
      '.dshSplitWs_goalTotal{flex:none;display:flex;flex-direction:column;gap:5px;padding:8px 10px 10px 12px;border-radius:9px;border:.5px solid rgba(94,231,255,.22);border-left:2px solid var(--sw-neon,#5ee7ff);background:linear-gradient(180deg,rgba(94,231,255,.08),rgba(94,231,255,.02))}',
      /* 阶段排序：总目标与阶段树之间，最右侧的小按钮。 */
      '.dshSplitWs_goalSortBar{flex:none;display:flex;justify-content:flex-end;margin:-4px 0}',
      '.dshSplitWs_goalSort{display:inline-flex;align-items:center;justify-content:center;flex:none;width:24px;height:24px;padding:0;border:.5px solid rgba(255,184,119,.28);border-radius:6px;background:rgba(255,184,119,.06);color:rgba(255,208,160,.9);font:inherit;cursor:pointer;transition:border-color .12s ease,background .12s ease,color .12s ease}',
      '.dshSplitWs_goalSort:hover,.dshSplitWs_goalSort:focus-visible{border-color:rgba(255,184,119,.7);background:rgba(255,184,119,.14);color:#ffe8cc;outline:none}',
      /* 卡片头：标签在左、操作在右，正文另起一行。 */
      '.dshSplitWs_goalCardHead{display:flex;align-items:center;gap:6px;flex-wrap:nowrap}',
      '.dshSplitWs_goalPhaseHead{flex-wrap:wrap;row-gap:4px}',
      '.dshSplitWs_goalActionSlot{flex:none;width:24px;height:24px}',
      '.dshSplitWs_goalCardLabel{flex:1 1 auto;min-width:0;font-size:12px;font-weight:600;line-height:18px;letter-spacing:.4px}',
      '.dshSplitWs_goalPhaseLabel{flex:0 1 auto;color:rgba(255,184,119,.9)}',
      '.dshSplitWs_goalTotalLabel{flex:1 1 auto;min-width:0;font-size:12px;font-weight:600;line-height:18px;letter-spacing:.4px;color:rgba(94,231,255,.9)}',
      /* 总目标正文：比另外两级大一档，作为整棵树的标题。 */
      '.dshSplitWs_goalTotalText{text-align:left;padding:0;border:0;background:transparent;color:#eaf6ff;font:inherit;font-size:17px;font-weight:500;line-height:1.55;cursor:text;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dshSplitWs_goalPlaceholder{color:var(--sw-muted,#7c98b3)}',
      /* 卡片正文统一单行：完整内容在编辑弹框里看。 */
      '.dshSplitWs_goalOneLine{flex:1 1 auto;min-width:0;display:block;text-align:left;padding:0;border:0;background:transparent;color:inherit;font:inherit;line-height:1.5;cursor:text;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      /* 卡片右侧的「+」：增加一个下级。 */
      /*
       * 「+」用两条绝对定位的线画，不用字形：不同字体的 `+` 在字面框里偏移不同，
       * 靠 line-height 微调永远只能对一种字体。两线交叉则天然居中。
       */
      '.dshSplitWs_goalAddInline{position:relative;flex:none;width:24px;height:24px;padding:0;box-sizing:border-box;border:.5px solid rgba(94,231,255,.34);border-radius:6px;background:transparent;cursor:pointer;transition:border-color .12s ease,background .12s ease}',
      '.dshSplitWs_goalAddInline::before,.dshSplitWs_goalAddInline::after{content:"";position:absolute;left:50%;top:50%;background:var(--sw-muted,#7c98b3);border-radius:1px;transform:translate(-50%,-50%);transition:background .12s ease}',
      '.dshSplitWs_goalAddInline::before{width:12px;height:1.5px}',
      '.dshSplitWs_goalAddInline::after{width:1.5px;height:12px}',
      '.dshSplitWs_goalAddInline:hover{border-color:rgba(94,231,255,.65);background:rgba(94,231,255,.12)}',
      '.dshSplitWs_goalAddInline:hover::before,.dshSplitWs_goalAddInline:hover::after{background:#dff4ff}',
      '.dshSplitWs_goalAddWarm{border-color:rgba(255,184,119,.4)}',
      '.dshSplitWs_goalAddWarm::before,.dshSplitWs_goalAddWarm::after{background:rgba(255,184,119,.85)}',
      '.dshSplitWs_goalAddWarm:hover{border-color:rgba(255,184,119,.75);background:rgba(255,184,119,.14)}',
      '.dshSplitWs_goalAddWarm:hover::before,.dshSplitWs_goalAddWarm:hover::after{background:#ffe8cc}',
      '.dshSplitWs_goalAddInline:hover{color:#dff4ff;border-color:rgba(94,231,255,.6);background:rgba(94,231,255,.12)}',

      /* 树：阶段是枝干，执行目标是叶子。 */
      '.dshSplitWs_goalTree{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;gap:8px;overflow-y:auto;padding-right:2px}',
      '.dshSplitWs_goalTreeEmpty{font-size:11.5px;color:var(--sw-muted,#7c98b3);padding:6px 2px}',
      '.dshSplitWs_goalNode{flex:none;display:flex;flex-direction:column}',
      '.dshSplitWs_goalTwisty{flex:none;width:22px;height:22px;padding:0;display:grid;place-items:center;border:0;border-radius:5px;background:transparent;color:#ffb877;font-size:14px;line-height:1;cursor:pointer;transition:color .12s ease,background .12s ease}',
      '.dshSplitWs_goalTwisty:hover{color:#ffd9b0;background:rgba(255,184,119,.12)}',
      '.dshSplitWs_goalNodeDot[data-status="doing"]{border-color:#ffd27a;background:linear-gradient(90deg,rgba(255,210,122,.85) 50%,transparent 50%)}',
      '.dshSplitWs_goalNodeDot[data-status="done"]{border-color:#6ee7a8;background:#6ee7a8}',
      /* 删除按钮常显但很淡：之前用 `父:hover` 才显示，父类一改名就永远看不见了。 */
      /*
       * 叉用两条线画，不用字形：`×` 在不同字体里字面偏移不同，
       * `place-items:center` 只能居中盒子，居不中字形。
       */
      '.dshSplitWs_goalDelete{position:relative;flex:none;width:24px;height:24px;padding:0;box-sizing:border-box;border:0;border-radius:6px;background:transparent;color:var(--sw-muted,#7c98b3);cursor:pointer;opacity:.45;transition:opacity .12s ease,color .12s ease,background .12s ease}',
      '.dshSplitWs_goalDelete::before,.dshSplitWs_goalDelete::after{content:"";position:absolute;left:50%;top:50%;width:10px;height:1.5px;border-radius:1px;background:currentColor}',
      '.dshSplitWs_goalDelete::before{transform:translate(-50%,-50%) rotate(45deg)}',
      '.dshSplitWs_goalDelete::after{transform:translate(-50%,-50%) rotate(-45deg)}',
      '.dshSplitWs_goalDelete:hover,.dshSplitWs_goalDelete:focus-visible{opacity:1;color:#ff8f8f;background:rgba(255,120,120,.14)}',
      '.dshSplitWs_goalDelete:hover{color:#ff8f8f;background:rgba(255,120,120,.14)}',

      /* 子节点：左侧竖线 + 每个叶子的短横线，构成树的分支。 */
      '.dshSplitWs_goalChildren{display:flex;flex-direction:column;margin-left:16px;padding-left:14px;border-left:1px solid rgba(255,184,119,.24)}',
      '.dshSplitWs_goalLeaf{position:relative;display:flex;align-items:center;gap:6px;padding:4px 2px;border-radius:5px}',
      '.dshSplitWs_goalLeaf:hover{background:rgba(94,231,255,.05)}',
      '.dshSplitWs_goalLeaf::before{content:"";position:absolute;left:-14px;top:12px;width:9px;height:1px;background:rgba(255,184,119,.3)}',
      '.dshSplitWs_goalLeafText{flex:1 1 auto;min-width:0;text-align:left;padding:0;border:0;background:transparent;color:#cfe4f5;font:inherit;font-size:13.5px;line-height:1.55;cursor:text;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      /* 序号：阶段用 `1.`，执行目标用 `1.1`，等宽数字对齐。 */
      '.dshSplitWs_goalSeq{flex:none;min-width:12px;text-align:right;font-size:12.5px;line-height:1.55;font-variant-numeric:tabular-nums;color:var(--sw-muted,#7c98b3);letter-spacing:.2px}',

      /*
       * 执行目标状态图标：方形色块，四种状态靠「形状 + 颜色」双通道区分。
       * 刻意不用圆形 —— 圆形在这个界面里已经代表过「任务节点」，会造成误读。
       *   未开始 = 空心方框
       *   执行中 = 方框 + 内部斜纹
       *   已完成 = 实心方 + 白勾
       *   已裁决 = 实心方 + 白横杠
       */
      '.dshSplitWs_goalStatus{position:relative;flex:none;width:13px;height:13px;margin-top:3px;padding:0;box-sizing:border-box;border:1.5px solid var(--sw-muted,#7c98b3);border-radius:3px;background:transparent;cursor:pointer;transition:border-color .12s ease,background .12s ease}',
      /* 阶段目标的状态只读显示：由负责人会话通过 goal_wall 修改，不提供点击控件。 */
      '.dshSplitWs_goalPhaseStatus{margin-top:0;cursor:default}',
      '.dshSplitWs_goalStatus[data-status="doing"]{border-color:#ffd27a}',
      '.dshSplitWs_goalStatus[data-status="doing"]::before{content:"";position:absolute;left:1.5px;top:1.5px;right:1.5px;bottom:1.5px;border-radius:1px;background:linear-gradient(135deg,#ffd27a 0 50%,transparent 50% 100%)}',
      '.dshSplitWs_goalStatus[data-status="done"]{border-color:#6ee7a8;background:#6ee7a8}',
      '.dshSplitWs_goalStatus[data-status="done"]::before,.dshSplitWs_goalStatus[data-status="done"]::after{content:"";position:absolute;background:#0d1b16;border-radius:1px}',
      '.dshSplitWs_goalStatus[data-status="done"]::before{width:4px;height:1.4px;left:2px;top:5.8px;transform:rotate(45deg)}',
      '.dshSplitWs_goalStatus[data-status="done"]::after{width:6px;height:1.4px;left:4.2px;top:4.8px;transform:rotate(-48deg)}',
      '.dshSplitWs_goalStatus[data-status="settled"]{border-color:#b28dff;background:#b28dff}',
      '.dshSplitWs_goalStatus[data-status="closed"]{border-color:#6b7684;background:#6b7684}',
      '.dshSplitWs_goalStatus[data-status="closed"]::before{content:"";position:absolute;left:50%;top:50%;width:7px;height:1.5px;border-radius:1px;background:#0d1218;transform:translate(-50%,-50%) rotate(-45deg)}',
      /* 已关闭的正文置灰：它不再是待办，也不该抢注意力。 */
      '.dshSplitWs_goalLeaf[data-status="closed"] .dshSplitWs_goalLeafText{color:#7c8a99}',
      '.dshSplitWs_goalStatus[data-status="settled"]::before{content:"";position:absolute;left:50%;top:50%;width:5.5px;height:1.4px;border-radius:1px;background:#1a1426;transform:translate(-50%,-50%)}',
      '.dshSplitWs_goalLeaf[data-status="settled"] .dshSplitWs_goalLeafText{color:#d9c9ff}',
      '.dshSplitWs_goalLeafDone{color:var(--sw-muted,#7c98b3);text-decoration:line-through;text-decoration-color:rgba(124,152,179,.5)}',

      /* 新增入口：虚线，和真实节点区分。 */
      '.dshSplitWs_goalAddLeaf:hover{color:#dff4ff;border-color:rgba(94,231,255,.45)}',
      '.dshSplitWs_goalAddPhase:hover{color:#dff4ff;border-color:rgba(94,231,255,.5)}',

      /* 删除确认：贴在待删项下方，不弹系统框。 */
      '.dshSplitWs_goalConfirm{display:flex;flex-direction:column;gap:5px;margin:2px 0 4px 20px;padding:6px 8px;border:.5px solid rgba(255,140,140,.4);border-radius:7px;background:rgba(60,20,24,.5)}',
      '.dshSplitWs_goalConfirmText{font-size:11px;line-height:1.4;color:#ffd9d9;overflow-wrap:anywhere}',
      '.dshSplitWs_goalConfirmActions{display:flex;gap:6px}',
      '.dshSplitWs_goalConfirmYes,.dshSplitWs_goalConfirmNo{flex:1 1 auto;padding:3px 8px;border-radius:5px;font:inherit;font-size:11px;cursor:pointer}',
      '.dshSplitWs_goalConfirmYes{border:.5px solid rgba(255,140,140,.5);background:rgba(255,120,120,.16);color:#ffd9d9}',
      '.dshSplitWs_goalConfirmNo{border:.5px solid var(--sw-line,rgba(94,231,255,.22));background:transparent;color:var(--sw-muted,#7c98b3)}',
      /* 阶段卡片：和总目标同一套卡片语言，但强调色更弱，避免抢走总目标。 */
      /*
       * 阶段卡片左右和总目标同宽（这样右侧「+」能对齐），层级感靠
       * `padding-left` 加一条内缩的暖色竖线表达。
       */
      '.dshSplitWs_goalPhaseCard{position:relative;margin-left:12px;border:.5px solid rgba(255,184,119,.22);border-radius:9px;background:rgba(255,184,119,.05);padding:7px 8px 7px 12px;gap:5px}',
      '.dshSplitWs_goalPhaseCard[data-open="true"]::before{background:#ffb877}',
      '.dshSplitWs_goalPhaseCardOpen{border-color:rgba(255,184,119,.42);background:rgba(255,184,119,.10)}',
      '.dshSplitWs_goalPhaseTitle{flex:none;width:100%;color:#ffd9b0;font-size:15px;font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dshSplitWs_goalPhaseTitle:hover{color:#ffe8cc}',
      /* 阶段标题右侧的执行目标统计：五态都显示，零值淡出；窄栏时整组换行。 */
      '.dshSplitWs_goalPhaseCounts{flex:none;display:flex;align-items:center;gap:4px;min-width:0}',
      '.dshSplitWs_goalPhaseSpacer{flex:1 1 0;min-width:0}',
      '.dshSplitWs_goalCountItem{display:inline-flex;align-items:center;gap:2px;font-size:10.5px;line-height:13px;font-variant-numeric:tabular-nums;white-space:nowrap;color:var(--sw-muted,#7c98b3)}',
      '.dshSplitWs_goalCountItem[data-status="todo"]{color:#9bb4ca}',
      '.dshSplitWs_goalCountItem[data-status="doing"]{color:#ffd27a}',
      '.dshSplitWs_goalCountItem[data-status="done"]{color:#6ee7a8}',
      '.dshSplitWs_goalCountItem[data-status="settled"]{color:#d9c9ff}',
      '.dshSplitWs_goalCountItem[data-status="closed"]{color:#9aa6b4}',
      '.dshSplitWs_goalCountItem[data-zero="true"]{opacity:.45}',
      '.dshSplitWs_goalCountNumber{min-width:6px}',
      '.dshSplitWs_goalCountDot{margin-top:0;cursor:default;pointer-events:none}',
      /* 负责人行：一行小字 + 紧凑下拉，和正文同缩进。 */
      '.dshSplitWs_goalOwnerRow{display:flex;align-items:center;gap:6px;min-width:0;margin-top:1px}',
      '.dshSplitWs_goalOwnerLabel{flex:none;font-size:10.5px;line-height:16px;color:var(--sw-muted,#7c98b3)}',
      /* 负责人：名字 + 齿轮，点齿轮才出下拉。 */
      '.dshSplitWs_goalOwnerName{flex:1 1 auto;min-width:0;font-size:11.5px;line-height:18px;color:#e0cbb4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dshSplitWs_goalOwnerEdit{position:relative;flex:none;width:20px;height:20px;padding:0;box-sizing:border-box;border:.5px solid transparent;border-radius:5px;background:transparent;cursor:pointer;transition:border-color .12s ease,background .12s ease}',
      /*
       * 齿轮用三个小圆点画，不用字形：`⚙` 在不同字体里大小和基线差异很大，
       * 而且容易和「删除」的叉混淆。三个点在小尺寸下更干净。
       */
      '.dshSplitWs_goalOwnerEdit::before{content:"";position:absolute;left:50%;top:50%;width:2px;height:2px;border-radius:50%;background:var(--sw-muted,#7c98b3);transform:translate(-50%,-50%);box-shadow:-5px 0 0 var(--sw-muted,#7c98b3),5px 0 0 var(--sw-muted,#7c98b3);transition:background .12s ease}',
      '.dshSplitWs_goalOwnerEdit:hover{border-color:rgba(255,184,119,.4);background:rgba(255,184,119,.1)}',
      '.dshSplitWs_goalOwnerEdit:hover::before{background:#ffd9b0;box-shadow:-5px 0 0 #ffd9b0,5px 0 0 #ffd9b0}',
      '.dshSplitWs_goalOwnerEditActive{border-color:rgba(255,184,119,.55);background:rgba(255,184,119,.16)}',
      '.dshSplitWs_goalOwnerSelect{flex:1 1 auto;min-width:0;padding:2px 6px;border:.5px solid rgba(255,184,119,.45);border-radius:5px;background:rgba(10,18,30,.85);color:#e0cbb4;font:inherit;font-size:11px;line-height:1.5;cursor:pointer;outline:none;color-scheme:dark}',
      '.dshSplitWs_goalOwnerSelect:hover{border-color:rgba(255,184,119,.5)}',
      '.dshSplitWs_goalOwnerSelect option{background:#101923;color:#e0cbb4}',
      /* 阶段负责人可多选：齿轮展开的复选框列表，限制高度、内部滚动。 */
      '.dshSplitWs_goalOwnerOptions{flex:1 1 auto;min-width:0;max-height:132px;overflow-y:auto;display:flex;flex-direction:column;gap:2px;padding:2px 4px;border:.5px solid rgba(255,184,119,.45);border-radius:5px;background:rgba(10,18,30,.85)}',
      '.dshSplitWs_goalOwnerOption{display:flex;align-items:center;gap:5px;min-width:0;padding:1px 2px;border-radius:4px;font-size:11px;line-height:1.5;color:#e0cbb4;cursor:pointer}',
      '.dshSplitWs_goalOwnerOption:hover{background:rgba(255,184,119,.12)}',
      '.dshSplitWs_goalOwnerOption input{flex:none;margin:0;accent-color:#ffb877}',
      '.dshSplitWs_goalOwnerOptionLabel{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshSplitWs_goalOwnerEmpty{flex:1 1 auto;font-size:11px;line-height:18px;color:var(--sw-muted,#7c98b3)}',
      /*
       * 验收块：放在阶段负责人下面，一块更淡的底色把它和阶段正文/负责人分开。
       * 第一行是「验收 + 正文」，第二行是验收负责人 —— 两行共用负责人那套控件。
       */
      '.dshSplitWs_goalAcceptBlock{display:flex;flex-direction:column;gap:3px;margin-top:3px;padding:4px 7px 5px;border:.5px solid rgba(94,231,255,.16);border-radius:7px;background:rgba(94,231,255,.04)}',
      '.dshSplitWs_goalAcceptRow{display:flex;align-items:center;gap:6px;min-width:0}',
      '.dshSplitWs_goalAcceptOwnerRow{display:flex;align-items:center;gap:6px;min-width:0}',
      '.dshSplitWs_goalAcceptLabel{flex:none;font-size:10.5px;line-height:16px;color:rgba(94,231,255,.8)}',
      '.dshSplitWs_goalAcceptText{flex:1 1 auto;min-width:0;text-align:left;padding:0;border:0;background:transparent;color:#cfe4f5;font:inherit;font-size:11.5px;line-height:18px;cursor:text;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dshSplitWs_goalAcceptText:hover{color:#eaf6ff}',
      /* ── 会议面板 ─────────────────────────────────────────── */
      '.dshSplitWs_meetingPanel{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;gap:8px;padding:10px;overflow-y:auto;box-sizing:border-box}',
      /*
       * 标题在上、工作区下拉在下：父级改成纵向排列且不拉伸，下拉撑满整行。
       * 不能用 `flex:1 1 auto`——会议面板本身是纵向 flex，那会让标题区吃掉
       * 整块剩余高度，把按钮和列表往下挤出一大片空白。
       */
      '.dshSplitWs_meetingHead{flex:none;min-width:0;display:flex;flex-direction:column;align-items:stretch;gap:6px}',
      /*
       * 标题同时承担「会议主题」的展示：单行、超长省略。
       * 详情页它仍在横向的 `.meetingNav` 里，所以保留 `flex:1 1 auto` 让长主题
       * 能收缩省略而不是把返回按钮顶出去。
       */
      '.dshSplitWs_meetingTitle{flex:1 1 auto;min-width:0;font-size:15px;font-weight:700;color:#dff4ff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dshSplitWs_meetingWsSelect{flex:none;width:100%;box-sizing:border-box;min-width:0;padding:4px 8px;border:.5px solid rgba(155,140,255,.3);border-radius:7px;background:rgba(10,18,30,.9);color:#d6d0ff;font:inherit;font-size:11.5px;cursor:pointer;outline:none;color-scheme:dark}',
      '.dshSplitWs_meetingWsSelect option{background:#101923;color:#d6d0ff}',
      '.dshSplitWs_meetingLabel{flex:1 1 auto;font-size:11px;line-height:16px;color:var(--sw-muted,#7c98b3)}',
      '.dshSplitWs_meetingTopicInput{flex:none;min-height:64px;width:100%;box-sizing:border-box;resize:vertical;padding:7px 9px;border:.5px solid rgba(155,140,255,.26);border-radius:8px;background:rgba(6,12,20,.7);color:#eae6ff;font:inherit;font-size:12.5px;line-height:1.55;outline:none}',
      '.dshSplitWs_meetingTopicInput:focus{border-color:rgba(155,140,255,.6);box-shadow:0 0 0 2px rgba(155,140,255,.12)}',
      '.dshSplitWs_meetingPicks{flex:none;display:flex;flex-direction:column;gap:3px;max-height:220px;overflow-y:auto}',
      '.dshSplitWs_meetingPicksHead{display:flex;align-items:center;gap:6px;margin-bottom:2px}',
      '.dshSplitWs_meetingCount{flex:none;font-size:10.5px;font-variant-numeric:tabular-nums;color:var(--sw-muted,#7c98b3)}',
      '.dshSplitWs_meetingPick{display:flex;align-items:center;gap:6px;padding:4px 6px;border-radius:6px;cursor:pointer;font-size:12px;color:#d6d0ff}',
      '.dshSplitWs_meetingPick:hover{background:rgba(155,140,255,.08)}',
      '.dshSplitWs_meetingPick input{flex:none;margin:0;accent-color:#9b8cff}',
      '.dshSplitWs_meetingPickBlocked{opacity:.45;cursor:not-allowed}',
      '.dshSplitWs_meetingPickName{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshSplitWs_meetingPickFlag{flex:none;font-size:10px;color:#ffb877}',
      '.dshSplitWs_meetingPrimary,.dshSplitWs_meetingSecondary,.dshSplitWs_meetingDanger{padding:6px 12px;border-radius:7px;font:inherit;font-size:12px;cursor:pointer;transition:background .12s ease}',
      '.dshSplitWs_meetingPrimary{border:.5px solid rgba(155,140,255,.55);background:rgba(155,140,255,.18);color:#eae6ff}',
      '.dshSplitWs_meetingPrimary:hover:not(:disabled){background:rgba(155,140,255,.3)}',
      '.dshSplitWs_meetingPrimary:disabled{opacity:.45;cursor:not-allowed}',
      '.dshSplitWs_meetingSecondary{border:.5px solid var(--sw-line,rgba(94,231,255,.22));background:transparent;color:var(--sw-muted,#7c98b3)}',
      '.dshSplitWs_meetingDanger{border:.5px solid rgba(255,140,140,.45);background:rgba(255,120,120,.12);color:#ffd9d9}',
      '.dshSplitWs_meetingMeta{flex:none;display:flex;align-items:center;gap:8px}',
      '.dshSplitWs_meetingStatus{font-size:12px;padding:1px 8px;border-radius:999px;border:.5px solid rgba(155,140,255,.35);color:#d6d0ff}',
      '.dshSplitWs_meetingStatus[data-status="paused"]{border-color:rgba(255,184,119,.45);color:#ffd9b0}',
      '.dshSplitWs_meetingStatus[data-status="done"]{border-color:rgba(110,231,168,.45);color:#8fe9b8}',
      '.dshSplitWs_meetingStatus[data-status="failed"],.dshSplitWs_meetingStatus[data-status="cancelled"]{border-color:rgba(255,140,140,.4);color:#ffb0b0}',
      '.dshSplitWs_meetingRound{font-size:12px;color:var(--sw-muted,#7c98b3)}',
      '.dshSplitWs_meetingError{flex:none;font-size:11px;line-height:1.4;color:#ff8f8f;overflow-wrap:anywhere}',
      '.dshSplitWs_meetingNote{flex:none;font-size:10.5px;line-height:1.4;color:#ffb877;overflow-wrap:anywhere}',
      '.dshSplitWs_meetingTurns{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;gap:6px;overflow-y:auto}',
      /*
       * 发言卡：左边框颜色按发言人区分，同一个人整场会议同色。
       *
       * 色相来自 `speakerTone()`（按参与者在列表里的固定顺序取模），
       * 0 号留给用户自己。只改左边框和一层很淡的底色 —— 整块都上色会让
       * 长发言读起来很累。
       */
      '.dshSplitWs_meetingTurn{flex:none;display:flex;flex-direction:column;gap:2px;padding:6px 8px;border-radius:8px;border-left:2px solid rgba(155,140,255,.5);background:rgba(155,140,255,.05)}',
      '.dshSplitWs_meetingTurn[data-speaker="0"]{border-left-color:#5ee7ff;background:rgba(94,231,255,.05)}',
      '.dshSplitWs_meetingTurn[data-speaker="1"]{border-left-color:#b28dff;background:rgba(178,141,255,.06)}',
      '.dshSplitWs_meetingTurn[data-speaker="2"]{border-left-color:#7ed6a5;background:rgba(126,214,165,.06)}',
      '.dshSplitWs_meetingTurn[data-speaker="3"]{border-left-color:#ffb877;background:rgba(255,184,119,.06)}',
      '.dshSplitWs_meetingTurn[data-speaker="4"]{border-left-color:#ff8fbf;background:rgba(255,143,191,.06)}',
      '.dshSplitWs_meetingTurn[data-speaker="5"]{border-left-color:#8fb8ff;background:rgba(143,184,255,.06)}',
      /* 没跑成功的发言压暗，别和正常内容抢注意力。 */
      '.dshSplitWs_meetingTurn[data-status=skipped],.dshSplitWs_meetingTurn[data-status=error]{opacity:.65}',
      '.dshSplitWs_meetingTurn[data-status="timeout"],.dshSplitWs_meetingTurn[data-status="skipped"],.dshSplitWs_meetingTurn[data-status="error"]{border-left-color:rgba(255,184,119,.5);background:rgba(255,184,119,.05)}',
      '.dshSplitWs_meetingTurnWho{display:flex;align-items:center;gap:6px}',
      '.dshSplitWs_meetingTurnName{flex:1 1 auto;min-width:0;font-size:12.5px;font-weight:600;color:#cbbfff}',
      '.dshSplitWs_meetingTurnFlag{flex:none;font-size:10px;color:#ffb877}',
      '.dshSplitWs_meetingTurnText{font-size:13.5px;line-height:1.55;color:#d9d4f0;white-space:pre-wrap;overflow-wrap:anywhere}',
      '.dshSplitWs_meetingSummary{flex:none;display:flex;flex-direction:column;gap:4px;padding:8px 10px;border-radius:8px;border:.5px solid rgba(110,231,168,.35);background:rgba(110,231,168,.06)}',
      '.dshSplitWs_meetingSummaryLabel{font-size:11px;font-weight:600;color:#8fe9b8}',
      '.dshSplitWs_meetingSummaryText{font-size:12px;line-height:1.6;color:#dff7ea;white-space:pre-wrap;overflow-wrap:anywhere}',
      '.dshSplitWs_meetingActions{flex:none;display:flex;gap:6px;flex-wrap:wrap;margin-top:2px}',
      /* 暂停时的用户发言区 */
      '.dshSplitWs_meetingSay{flex:none;display:flex;flex-direction:column;gap:6px;padding:8px 9px;border:.5px solid rgba(94,231,255,.22);border-radius:8px;background:rgba(94,231,255,.04)}',
      '.dshSplitWs_meetingSayInput{min-height:52px;width:100%;box-sizing:border-box;resize:vertical;padding:6px 8px;border:.5px solid rgba(94,231,255,.2);border-radius:6px;background:rgba(6,12,20,.7);color:#dff4ff;font:inherit;font-size:12px;line-height:1.55;outline:none}',
      '.dshSplitWs_meetingSayInput:focus{border-color:rgba(94,231,255,.55)}',
      /* 自动继续开关 */
      '.dshSplitWs_meetingAuto{flex:none;display:flex;align-items:center;gap:8px;flex-wrap:wrap}',
      '.dshSplitWs_meetingAutoLabel{display:flex;align-items:center;gap:6px;font-size:11.5px;color:#cbbfff;cursor:pointer}',
      '.dshSplitWs_meetingAutoLabel input{margin:0;accent-color:#9b8cff}',
      '.dshSplitWs_meetingAutoHint{font-size:10px;color:var(--sw-muted,#7c98b3)}',
      '.dshSplitWs_meetingEmpty{font-size:12.5px;color:var(--sw-muted,#7c98b3);padding:6px 2px}',
      /* 导航：返回箭头 + 标题行 */
      '.dshSplitWs_meetingNav{flex:none;display:flex;align-items:center;gap:4px;min-width:0}',
      '.dshSplitWs_meetingBack{flex:none;width:22px;height:22px;padding:0;display:grid;place-items:center;border:.5px solid var(--sw-line,rgba(94,231,255,.2));border-radius:6px;background:transparent;color:var(--sw-muted,#7c98b3);font:inherit;font-size:15px;line-height:1;cursor:pointer}',
      '.dshSplitWs_meetingBack:hover{color:#eae6ff;border-color:rgba(155,140,255,.5)}',
      /* 会议列表 */
      '.dshSplitWs_meetingRows{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;gap:5px;overflow-y:auto}',
      /*
       * 会议列表项：以前整行是个 button，加了删除按钮之后不能再嵌套 button
       * （HTML 里不允许），所以外层改成 div，打开动作挪到内部的 button 上。
       */
      /* 「谁在思考」：小圆点 + 名字，跑起来时才出现。 */
      /* 「开始会议」按钮独立成行，未开始时这是唯一的主操作。 */
      '.dshSplitWs_meetingSpeaking{display:flex;align-items:center;gap:6px;margin:2px 0 6px;padding:5px 8px;border-radius:6px;background:rgba(94,231,255,.08);border:.5px solid rgba(94,231,255,.28);color:#9fe6ff;font-size:12.5px;line-height:1.5}',
      '.dshSplitWs_meetingSpeakingDot{flex:none;width:6px;height:6px;border-radius:50%;background:#5ee7ff;animation:dshSplitWsMeetingPulse 1.4s ease-out infinite}',
      '.dshSplitWs_meetingRow{display:flex;align-items:center;gap:8px;padding:8px 8px 8px 10px;border:.5px solid var(--sw-line,rgba(94,231,255,.16));border-left:2px solid rgba(155,140,255,.45);border-radius:8px;background:rgba(155,140,255,.04);transition:background .12s ease,border-color .12s ease}',
      /* 四档边框色：没开始=灰、进行中=青、已暂停=橙、已结束=绿、失败=红。 */
      '.dshSplitWs_meetingRow[data-tone=idle]{border-left-color:rgba(124,152,179,.6);background:rgba(124,152,179,.05)}',
      '.dshSplitWs_meetingRow[data-tone=live]{border-left-color:#5ee7ff;background:rgba(94,231,255,.07);border-color:rgba(94,231,255,.32)}',
      '.dshSplitWs_meetingRow[data-tone=paused]{border-left-color:#ffb877;background:rgba(255,184,119,.07);border-color:rgba(255,184,119,.3)}',
      '.dshSplitWs_meetingRow[data-tone=done]{border-left-color:rgba(110,220,160,.6);background:rgba(110,220,160,.04)}',
      '.dshSplitWs_meetingRow[data-tone=failed]{border-left-color:#ff7b7b;background:rgba(255,123,123,.06);border-color:rgba(255,123,123,.3)}',
      '.dshSplitWs_meetingRow:hover{background:rgba(94,231,255,.09)}',
      /* 状态点：圆点表「未开始/进行中/已结束」，暂停画成小方块，失败是红点。 */
      '.dshSplitWs_meetingRowDot{flex:none;width:8px;height:8px;border-radius:50%;box-sizing:border-box;background:var(--sw-muted,#7c98b3)}',
      '.dshSplitWs_meetingRowDot[data-tone=idle]{background:transparent;border:1px solid var(--sw-muted,#7c98b3)}',
      '.dshSplitWs_meetingRowDot[data-tone=live]{background:#5ee7ff;box-shadow:0 0 0 0 rgba(94,231,255,.55);animation:dshSplitWsMeetingPulse 1.6s ease-out infinite}',
      '.dshSplitWs_meetingRowDot[data-tone=paused]{background:#ffb877;border-radius:2px}',
      '.dshSplitWs_meetingRowDot[data-tone=done]{background:rgba(110,220,160,.85)}',
      '.dshSplitWs_meetingRowDot[data-tone=failed]{background:#ff7b7b}',
      '@keyframes dshSplitWsMeetingPulse{0%{box-shadow:0 0 0 0 rgba(94,231,255,.5)}70%{box-shadow:0 0 0 5px rgba(94,231,255,0)}100%{box-shadow:0 0 0 0 rgba(94,231,255,0)}}',
      /* 打开区域占满剩余宽度，删除按钮贴右。 */
      '.dshSplitWs_meetingRowOpen{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px;padding:0;border:0;background:transparent;font:inherit;color:inherit;text-align:left;cursor:pointer}',
      /*
       * 删除按钮：叉号用两个伪元素画，不放字符。
       *
       * 早先只给了尺寸和边框、**没给任何内容**，于是它是个 20×20 的空透明块 ——
       * 界面上完全看不见。叉号用 CSS 画还能保证与 `goalDelete` 同一套线条风格，
       * 不受字体里「×」大小和基线差异影响。
       */
      '.dshSplitWs_meetingRowForget{position:relative;flex:none;width:22px;height:22px;padding:0;box-sizing:border-box;border:.5px solid transparent;border-radius:5px;background:transparent;color:#9fb4c6;cursor:pointer;transition:color .12s ease,border-color .12s ease,background .12s ease}',
      '.dshSplitWs_meetingRowForget::before,.dshSplitWs_meetingRowForget::after{content:"";position:absolute;left:50%;top:50%;width:10px;height:1.6px;border-radius:1px;background:currentColor}',
      '.dshSplitWs_meetingRowForget::before{transform:translate(-50%,-50%) rotate(45deg)}',
      '.dshSplitWs_meetingRowForget::after{transform:translate(-50%,-50%) rotate(-45deg)}',
      '.dshSplitWs_meetingRowForget:hover,.dshSplitWs_meetingRowForget:focus-visible{color:#ff8f8f;border-color:rgba(255,143,143,.45);background:rgba(255,143,143,.12)}',
      '.dshSplitWs_meetingRowForget:disabled{opacity:.4;cursor:default}',
      '.dshSplitWs_meetingRow:hover{background:rgba(155,140,255,.1);border-color:rgba(155,140,255,.35)}',
      '.dshSplitWs_meetingRowTopic{font-size:13.5px;font-weight:500;color:#eae6ff;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshSplitWs_meetingRowSub{font-size:12px;color:var(--sw-muted,#7c98b3)}',

      /* 大编辑弹框：居中、半透明遮罩，内容区用多行 textarea。 */
      '.dshSplitWs_goalEditorMask{position:fixed;z-index:2147483100;inset:0;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(4,8,14,.62);backdrop-filter:blur(2px)}',
      '.dshSplitWs_goalEditor{display:flex;flex-direction:column;gap:12px;width:min(1180px,calc(100vw - 48px));height:min(86vh,860px);padding:18px;border-radius:12px;border:1px solid rgba(94,231,255,.28);background:#101923;box-shadow:0 24px 64px rgba(0,0,0,.5)}',
      '.dshSplitWs_goalEditorTitle{flex:none;font-size:13px;font-weight:600;color:#dff4ff}',
      '.dshSplitWs_goalEditorInput{flex:1 1 auto;min-height:320px;font-size:13.5px;width:100%;box-sizing:border-box;resize:vertical;padding:10px 12px;border:1px solid var(--sw-line,rgba(94,231,255,.25));border-radius:8px;background:rgba(6,12,20,.75);color:#eaf6ff;font:inherit;font-size:13px;line-height:1.6;outline:none}',
      '.dshSplitWs_goalEditorInput:focus{border-color:rgba(94,231,255,.55);box-shadow:0 0 0 2px rgba(94,231,255,.12)}',
      '.dshSplitWs_goalEditorActions{flex:none;display:flex;align-items:center;gap:8px}',
      '.dshSplitWs_goalEditorHint{flex:1 1 auto;min-width:0;font-size:10.5px;color:var(--sw-muted,#7c98b3)}',
      '.dshSplitWs_goalEditorCancel,.dshSplitWs_goalEditorSave{padding:5px 14px;border-radius:7px;font:inherit;font-size:12px;cursor:pointer}',
      '.dshSplitWs_goalEditorCancel{border:.5px solid var(--sw-line,rgba(94,231,255,.28));background:transparent;color:var(--sw-muted,#7c98b3)}',
      '.dshSplitWs_goalEditorCancel:hover{color:#dff4ff}',
      '.dshSplitWs_goalEditorSave{border:.5px solid rgba(94,231,255,.55);background:rgba(94,231,255,.16);color:#dff4ff}',
      '.dshSplitWs_goalEditorSave:hover{background:rgba(94,231,255,.26)}',
      /* 目标正文的 Markdown 渲染：紧凑排版，不引入文档级留白。 */
      '.dshSplitWs_railError{font-size:10.5px;line-height:1.5;color:var(--dsw-alias-state-error-primary);padding:0 2px 4px}',
      '.dshSplitWs_railEmpty{font-size:11px;line-height:1.6;color:var(--sw-muted,#7c98b3);padding:6px 4px}',
      '.dshSplitWs_railList{flex:1 1 auto;min-height:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));align-content:start;gap:12px 8px;overflow-y:auto;padding:4px 4px 8px}',
      /*
       * 便签本体：纸色渐变 + 胶带 + 折角 + 轻微旋转。
       * 旋转角由 --tilt 提供（每个索引一个固定角度），悬停时扶正并抬起。
       */
      '.dshSplitWs_railSticky{position:relative;transform:rotate(var(--tilt,0deg));margin:0;padding:16px 10px 8px;border-radius:3px;background:linear-gradient(158deg,#fff8b8,#ffe873);color:#3f3208;box-shadow:0 6px 14px rgba(0,0,0,.4),inset 0 1px 0 rgba(255,255,255,.55);transition:transform .16s ease,box-shadow .16s ease}',
      '.dshSplitWs_railSticky:hover{transform:rotate(0deg) translateY(-2px);box-shadow:0 12px 22px rgba(0,0,0,.5),inset 0 1px 0 rgba(255,255,255,.55)}',
      '.dshSplitWs_railSticky[data-editing=true]{transform:none;box-shadow:0 12px 24px rgba(0,0,0,.5)}',
      '.dshSplitWs_railSticky[data-color=pink]{background:linear-gradient(158deg,#ffe1ec,#ffb9d6);color:#4c1330}',
      '.dshSplitWs_railSticky[data-color=blue]{background:linear-gradient(158deg,#e0f1ff,#b9dcff);color:#0d2c47}',
      '.dshSplitWs_railSticky[data-color=green]{background:linear-gradient(158deg,#e4fbdc,#c6f0b8);color:#173b12}',
      '.dshSplitWs_railTape{position:absolute;top:-6px;left:50%;width:62px;height:15px;transform:translateX(-50%) rotate(-2.5deg);background:rgba(255,255,255,.5);box-shadow:0 1px 3px rgba(0,0,0,.25);border-radius:1px}',
      '.dshSplitWs_railFold{position:absolute;right:0;bottom:0;width:0;height:0;border-style:solid;border-width:0 0 15px 15px;border-color:transparent transparent rgba(0,0,0,.14) transparent}',
      '.dshSplitWs_railStickyText{font-size:12.5px;line-height:1.6;white-space:pre-wrap;word-break:break-word;max-height:132px;overflow:auto;cursor:text;outline:none}',
      '.dshSplitWs_railStickyText:focus-visible{outline:2px solid rgba(0,0,0,.35);outline-offset:2px;border-radius:2px}',
      '.dshSplitWs_railStickyInput{width:100%;min-height:92px;box-sizing:border-box;border:0;border-radius:2px;background:rgba(255,255,255,.28);color:inherit;font:inherit;font-size:12.5px;line-height:1.6;padding:4px 6px;resize:vertical;outline:none}',
      '.dshSplitWs_railStickyTools{display:flex;align-items:center;justify-content:flex-end;gap:5px;margin-top:6px;opacity:0;transition:opacity .12s ease}',
      '.dshSplitWs_railSticky:hover .dshSplitWs_railStickyTools,.dshSplitWs_railSticky[data-editing=true] .dshSplitWs_railStickyTools{opacity:1}',
      '.dshSplitWs_railDot{width:11px;height:11px;padding:0;border:1px solid rgba(0,0,0,.28);border-radius:50%;cursor:pointer}',
      '.dshSplitWs_railDot[data-color=yellow]{background:#ffd83d}',
      '.dshSplitWs_railDot[data-color=pink]{background:#ff9ec4}',
      '.dshSplitWs_railDot[data-color=blue]{background:#7cc4ff}',
      '.dshSplitWs_railDot[data-color=green]{background:#8fe07a}',
      '.dshSplitWs_railDot[data-active=true]{box-shadow:0 0 0 2px rgba(0,0,0,.45)}',
      '.dshSplitWs_railStickyDel{position:relative;display:block;width:16px;height:16px;padding:0;border:0;border-radius:50%;background:rgba(0,0,0,.12);color:inherit;font:inherit;cursor:pointer}',
      /* 叉用两条线画，不依赖字形：不同字体里 `×` 的字面偏移不一样，永远对不齐 */
      '.dshSplitWs_railStickyDel::before,.dshSplitWs_railStickyDel::after{content:"";position:absolute;left:50%;top:50%;width:7px;height:1.2px;border-radius:1px;background:currentColor}',
      '.dshSplitWs_railStickyDel::before{transform:translate(-50%,-50%) rotate(45deg)}',
      '.dshSplitWs_railStickyDel::after{transform:translate(-50%,-50%) rotate(-45deg)}',
      /*
       * 字形单独一层：flex 能把盒子居中，但 `×` 的字形在字面框里偏上，
       * 再用 0.5px 微调，圆点里的叉看起来才是正的。
       */
      '.dshSplitWs_railX{display:block;font-size:12px;line-height:1;transform:translateY(.5px)}',
      '.dshSplitWs_railStickyDel:hover{background:rgba(0,0,0,.28)}',
      '.dshSplitWs_railDraftActions{display:flex;justify-content:flex-end;gap:6px;margin-top:6px}',
      '.dshSplitWs_railMini{height:20px;padding:0 8px;border:1px solid rgba(0,0,0,.2);border-radius:5px;background:rgba(255,255,255,.35);color:inherit;font:inherit;font-size:10.5px;cursor:pointer}',
      '.dshSplitWs_railMini:hover:not(:disabled){background:rgba(255,255,255,.55)}',
      /*
       * 活动流：一行一条，左侧圆点按类型着色；整行可点，打开相关会话浮窗。
       */
      '.dshSplitWs_railFeedList{display:flex;flex-direction:column;gap:1px;overflow-y:auto;padding:2px 0 6px}',
      '.dshSplitWs_railFeedRow{display:flex;align-items:center;gap:6px;width:100%;padding:3px 6px;border:0;border-radius:6px;background:transparent;color:var(--sw-text,#dff4ff);font:inherit;font-size:11.5px;text-align:left;cursor:pointer}',
      '.dshSplitWs_railFeedRow:hover{background:rgba(94,231,255,.09)}',
      '.dshSplitWs_railFeedDot{flex:none;width:6px;height:6px;border-radius:50%;background:var(--sw-muted,#7c98b3)}',
      '.dshSplitWs_railFeedRow[data-tone=dispatch] .dshSplitWs_railFeedDot{background:#5ee7ff}',
      '.dshSplitWs_railFeedRow[data-tone=active] .dshSplitWs_railFeedDot{background:#4fd8a8}',
      '.dshSplitWs_railFeedRow[data-tone=consult] .dshSplitWs_railFeedDot{background:#c084fc}',
      '.dshSplitWs_railFeedRow[data-tone=complete] .dshSplitWs_railFeedDot{background:#6ef0b8}',
      '.dshSplitWs_railFeedRow[data-tone=review] .dshSplitWs_railFeedDot{background:#ffd166}',
      '.dshSplitWs_railFeedRow[data-tone=corrected] .dshSplitWs_railFeedDot{background:#ff9f6e}',
      '.dshSplitWs_railFeedRow[data-tone=blocked] .dshSplitWs_railFeedDot{background:#ff7ad9}',
      '.dshSplitWs_railFeedRow[data-tone=paused] .dshSplitWs_railFeedDot{background:#a78bfa}',
      '.dshSplitWs_railFeedRow[data-tone=interrupted] .dshSplitWs_railFeedDot,.dshSplitWs_railFeedRow[data-tone=stopped] .dshSplitWs_railFeedDot{background:#ff6b8a}',
      '.dshSplitWs_railFeedTime{flex:none;color:var(--sw-muted,#7c98b3);font-variant-numeric:tabular-nums;font-size:10.5px}',
      '.dshSplitWs_railFeedText{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      /*
       * 不再按视口宽度隐藏右栏。
       *
       * 早先 ≤1100px 时整条 `railWrap` 一起 `display:none`，目标墙/会议/便签
       * 三个入口全部消失且没有别的入口。而图标栏是这三个功能唯一的入口，
       * 收起态只占 42px —— 让用户自己决定要不要展开，比按宽度猜更合理。
       */

      '.dshSplitWs_graphPicker{flex:none;width:224px;min-height:0;box-sizing:border-box;display:flex;flex-direction:column;border-right:.5px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}',
      '.dshSplitWs_graphPickerHead{flex:none;display:flex;flex-direction:column;gap:2px;padding:10px 12px 8px;border-bottom:.5px solid var(--dsw-alias-border-l1)}',
      '.dshSplitWs_graphPickerHeadTop{display:flex;align-items:center;justify-content:space-between;gap:8px}',
      '.dshSplitWs_graphPickerTitle{font-size:12px;line-height:18px;font-weight:600;color:var(--dsw-alias-label-primary)}',
      '.dshSplitWs_graphPickerCollapse{flex:none;width:22px;height:22px;padding:0;border:.5px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font:inherit;font-size:14px;line-height:20px;cursor:pointer}',
      '.dshSplitWs_graphPickerCollapse:hover{color:var(--dsw-alias-label-primary);border-color:var(--dshSplitWs-accent)}',
      '.dshSplitWs_graphPickerExpand{position:absolute;left:8px;top:8px;z-index:5;width:26px;height:26px;padding:0;border:.5px solid var(--dsw-alias-border-l1);border-radius:7px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font:inherit;font-size:16px;line-height:24px;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.25)}',
      '.dshSplitWs_graphPickerExpand:hover{color:var(--dsw-alias-label-primary);border-color:var(--dshSplitWs-accent)}',
      '.dshSplitWs_graphPickerHint{font-size:10.5px;line-height:15px;color:var(--dsw-alias-label-secondary)}',
      '.dshSplitWs_graphPickerScroll{flex:1;min-height:0;overflow:auto;padding:6px}',
      '.dshSplitWs_graphPickerEmpty{padding:16px 8px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;text-align:center}',
      '.dshSplitWs_graphPickerGroup{display:flex;flex-direction:column}',
      '.dshSplitWs_graphPickerGroupHead{display:flex;align-items:center;gap:4px;width:100%;box-sizing:border-box;padding:3px 4px 3px 6px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px;text-align:left;cursor:pointer;user-select:none}',
      '.dshSplitWs_graphPickerGroupHead:hover{background:var(--dsw-alias-bg-layer-2)}',
      // 展开/收起只由这一块承担，右侧两个创建图标是它的兄弟节点（不能嵌套按钮）。
      '.dshSplitWs_graphPickerGroupToggle{display:flex;align-items:center;gap:6px;flex:1;min-width:0;padding:2px 0;border:0;border-radius:4px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}',
      '.dshSplitWs_graphPickerGroupActions{flex:none;display:flex;align-items:center;gap:2px}',
      /*
       * 工作区行右侧的「创建会话 / 创建员工」图标。默认半透明常驻（不是只在 hover
       * 时才出现），否则用户根本不知道这里有入口；悬停或聚焦时压亮。
       */
      '.dshSplitWs_graphPickerGroupAction{display:flex;align-items:center;justify-content:center;flex:none;width:22px;height:22px;box-sizing:border-box;padding:0;border:0;border-radius:5px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;opacity:.72;transition:opacity .12s ease,color .12s ease,background .12s ease}',
      '.dshSplitWs_graphPickerGroupAction:hover{opacity:1;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-3,var(--dsw-alias-bg-layer-2))}',
      '.dshSplitWs_graphPickerGroupAction:focus-visible{outline:2px solid var(--dshSplitWs-accent);outline-offset:1px;opacity:1}',
      '.dshSplitWs_graphPickerGroupAction:disabled{opacity:.32;cursor:default}',
      '.dshSplitWs_graphPickerChevron{flex:none;width:12px;color:var(--dsw-alias-label-secondary);font-size:10px;line-height:18px}',
      '.dshSplitWs_graphPickerGroupLabel{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:550}',
      '.dshSplitWs_graphPickerItems{display:flex;flex-direction:column;gap:1px;padding:2px 0 4px}',
      '.dshSplitWs_graphPickerItem{display:flex;align-items:center;gap:6px;box-sizing:border-box;margin-left:12px;padding:5px 8px;border:.5px solid transparent;border-radius:6px;color:var(--dsw-alias-label-primary);font-size:12px;line-height:18px;cursor:grab;user-select:none}',
      '.dshSplitWs_graphPickerItem:hover{background:var(--dsw-alias-bg-layer-2)}',
      '.dshSplitWs_graphPickerItem:active{cursor:grabbing}',
      '.dshSplitWs_graphPickerItem:focus-visible{outline:2px solid var(--dshSplitWs-accent);outline-offset:1px}',
      '.dshSplitWs_graphScroll{flex:1;min-width:0;min-height:0;overflow:auto;padding:10px}',
      '.dshSplitWs_graphScroll[data-drop=true]{outline:2px dashed var(--dshSplitWs-accent);outline-offset:-4px}',
      '.dshSplitWs_graphCanvas{position:relative;min-width:100%;min-height:100%;cursor:grab}',
      /* 按住空白处左右拖动时切到抓取状态，并禁止误选画布文字。 */
      '.dshSplitWs_graphScroll[data-panning=true]{user-select:none}',
      '.dshSplitWs_graphScroll[data-panning=true] .dshSplitWs_graphCanvas{cursor:grabbing}',
      // SVG 层是纯装饰（不接收指针），所以整块 `pointer-events:none`；唯一例外是每条边
      // 中点那个删除按钮 —— 它要能点，单独把指针事件打开。
      '.dshSplitWs_graphSvg{position:absolute;left:0;top:0;pointer-events:none;overflow:visible}',
      '.dshSplitWs_graphEdge{stroke:var(--dsw-alias-border-l2);stroke-width:1.6;stroke-linecap:round}',
      '.dshSplitWs_graphEdgePending{stroke:var(--dshSplitWs-accent);stroke-dasharray:5 4}',
      '.dshSplitWs_graphArrow{fill:var(--dsw-alias-label-secondary)}',
      '.dshSplitWs_graphEdgeEdit{pointer-events:auto;cursor:pointer}',
      '.dshSplitWs_graphEdgeEdit circle:first-child{fill:var(--dsw-alias-bg-layer-2);stroke:var(--dsw-alias-border-l2);stroke-width:1}',
      '.dshSplitWs_graphEdgeEdit circle:not(:first-child){fill:var(--dsw-alias-label-secondary)}',
      '.dshSplitWs_graphEdgeEdit:hover circle:first-child{fill:var(--dshSplitWs-accent);stroke:var(--dshSplitWs-accent)}',
      '.dshSplitWs_graphEdgeEdit:hover circle:not(:first-child){fill:var(--dsw-static-neutral-00)}',
      // 箭头上的说明标签：只是说明，不接收指针（点击要落到箭头或卡片上）。
      '.dshSplitWs_graphEdgeNote{position:absolute;transform:translate(-50%,-50%);max-width:220px;padding:2px 8px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none}',
      // 说明编辑面板：位置就是那条边中点，用户不会搞不清在改哪一条。
      '.dshSplitWs_graphEdgeEditor{position:absolute;transform:translate(-50%,8px);width:280px;display:flex;flex-direction:column;gap:6px;padding:10px;border:.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 8px 24px rgba(0,0,0,.24);z-index:2}',
      '.dshSplitWs_graphEdgeEditorTitle{font-size:12.5px;line-height:18px;font-weight:550}',
      '.dshSplitWs_graphEdgeEditorHint{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}',
      '.dshSplitWs_graphEdgeEditorInput{width:100%;min-height:64px;resize:vertical;box-sizing:border-box;padding:6px 8px;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:18px}',
      '.dshSplitWs_graphEdgeEditorInput:focus-visible{outline:2px solid var(--dshSplitWs-accent);outline-offset:1px}',
      '.dshSplitWs_graphEdgeEditorActions{display:flex;align-items:center;gap:6px}',
      '.dshSplitWs_graphEdgeEditorActions .dshSplitWs_button{flex:1 1 auto;width:auto;min-width:0;justify-content:center;text-align:center}',
      /*
       * 改卡片名称的弹层。
       *
       * 遮罩铺满 `graphBody`（左侧选择器 + 画布），因此点画布别处、点选择器都会被
       * 当成「取消」；面板本身 stopPropagation，点输入框与按钮不会误关。
       * 层级比箭头编辑面板高一层：改名是短暂模态，编辑面板是常驻浮层。
       */
      '.dshSplitWs_graphRenameBackdrop{position:absolute;inset:0;z-index:5;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(4,8,14,.55);backdrop-filter:blur(2px)}',
      '.dshSplitWs_graphRenamePanel{width:min(360px,100%);display:flex;flex-direction:column;gap:8px;padding:14px 16px;border:.5px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 18px 48px rgba(0,0,0,.45)}',
      '.dshSplitWs_graphRenameTitle{font-size:13px;line-height:20px;font-weight:600;color:var(--dsw-alias-label-primary)}',
      '.dshSplitWs_graphRenameHint{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}',
      '.dshSplitWs_graphRenameInput{width:100%;box-sizing:border-box;padding:7px 9px;border:.5px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:20px}',
      '.dshSplitWs_graphRenameInput:focus-visible{outline:2px solid var(--dsw-alias-accent-primary,var(--dshSplitWs-accent));outline-offset:1px}',
      '.dshSplitWs_graphRenameError{font-size:11.5px;line-height:17px;color:var(--dsw-alias-state-error-primary);word-break:break-word}',
      '.dshSplitWs_graphRenameActions{display:flex;align-items:center;justify-content:flex-end;gap:8px}',
      '.dshSplitWs_graphRenameActions .dshSplitWs_button{width:auto;min-width:64px;justify-content:center;text-align:center;line-height:1}',
      '.dshSplitWs_graphWorkNotePanel{width:min(460px,100%)}',
      '.dshSplitWs_graphWorkNoteInput{min-height:150px;resize:vertical;line-height:19px}',
      '.dshSplitWs_graphWorkNoteCount{font-size:10.5px;line-height:15px;color:var(--dsw-alias-label-secondary);text-align:right;margin-top:-2px}',
      '.dshSplitWs_graphCard{position:absolute;display:flex;flex-direction:row;gap:0;box-sizing:border-box;padding:0;border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);cursor:pointer;overflow:hidden;user-select:none;-webkit-user-select:none}',
      // 拖动排序：被拖动的整块（整棵树 / 整个工作区分组）虚化，目标块由画布上的边框层整体框出。
      '.dshSplitWs_graphCanvas[data-reordering=true]{cursor:grabbing}',
      // 被拖动的整块：虚化 + 跟随指针平移（位移由脚本写 inline transform）。
      '.dshSplitWs_graphCard[data-reordering=dragged]{opacity:.35;filter:grayscale(.45) blur(.4px);pointer-events:none;transition:none;will-change:transform}',
      // 被拖动树内部的连线（及其说明标签）也一起虚化；位移由脚本写 transform。
      '.dshSplitWs_graphCanvas [data-edge-from][data-reordering=dragged]{opacity:.35;filter:grayscale(.45) blur(.4px);pointer-events:none}',
      '.dshSplitWs_graphDropFrame{position:absolute;z-index:2;box-sizing:border-box;border:2px solid var(--dshSplitWs-accent);border-radius:14px;background:color-mix(in srgb,var(--dshSplitWs-accent) 6%,transparent);box-shadow:0 0 0 4px color-mix(in srgb,var(--dshSplitWs-accent) 14%,transparent);pointer-events:none}',
      '.dshSplitWs_graphCardBody{display:flex;flex:1 1 auto;flex-direction:column;gap:4px;min-width:0;padding:10px 12px}',
      // 右上角有动作按钮时，正文右侧让出按钮那一列，标题不会被压住。
      '.dshSplitWs_graphCard[data-actions=true] .dshSplitWs_graphCardWorkspace{padding-right:88px}',
      // 左侧小人：固定宽度，竖线只占视觉宽度；整块不接收指针，点击仍落在卡片上。
      '.dshSplitWs_graphCardAgent{position:relative;flex:none;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;width:46px;color:var(--card-accent,var(--dshSplitWs-accent));pointer-events:auto}',
      '.dshSplitWs_graphCardAgent > svg:first-child{opacity:.42}',
      '.dshSplitWs_graphCardAgent[data-speaking=true]{opacity:1}',
      '.dshSplitWs_graphTalk{position:absolute;left:50%;bottom:6px;z-index:1;display:inline-flex;align-items:center;justify-content:center;width:22px;height:16px;padding:0;border:0;border-radius:3px;background:transparent;color:var(--dshSplitWs-accent);pointer-events:auto;cursor:pointer;transform:translateX(-50%)}',
      '.dshSplitWs_graphTalk:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2)}',
      '.dshSplitWs_graphTalk:focus-visible{outline:1.5px solid var(--dshSplitWs-accent);outline-offset:1px}',
      '.dshSplitWs_graphTalkOn{color:var(--dshSplitWs-accent)}',
      '.dshSplitWs_graphCardAgent .dshSplitWs_graphTalk svg{width:15px;height:15px;overflow:visible;shape-rendering:auto}',
      '.dshSplitWs_graphPreview{position:fixed;z-index:1000;box-sizing:border-box;padding:12px 14px;border:.5px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:0 12px 32px rgba(0,0,0,.35);pointer-events:auto;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:rgba(94,231,255,.45) transparent;font-family:"Microsoft YaHei","PingFang SC","Noto Sans SC",system-ui,-apple-system,sans-serif;font-size:14px;line-height:22px;font-weight:400}',
      '.dshSplitWs_graphPreviewTitle{font-weight:500;font-size:14px;line-height:22px;margin-bottom:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dshSplitWs_graphPreviewRow{display:flex;gap:8px;align-items:flex-start;margin-top:8px}',
      '.dshSplitWs_graphPreviewLabel{flex:none;color:var(--dshSplitWs-accent);font-size:14px;line-height:22px}',
      '.dshSplitWs_graphPreviewText{min-width:0;color:var(--dsw-alias-label-primary);font-size:14px;line-height:22px;font-weight:400;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}',
      '.dshSplitWs_graphPreviewText[data-empty=true]{color:var(--dsw-alias-label-tertiary)}',
      '.dshSplitWs_graphPreviewEmpty{color:var(--dsw-alias-label-tertiary);margin-top:6px;font-size:14px;line-height:22px}',
      '.dshSplitWs_graphCardAgent::before{content:"";position:absolute;right:0;top:10px;bottom:10px;width:1px;background:var(--dsw-alias-border-l1)}',
      '.dshSplitWs_graphCardAgent svg{width:40px;height:45px;overflow:visible;shape-rendering:crispEdges}',
      /*
       * 小人：静止时就是原来的 12×16 剪影；运行中才播放「砌墙」动画。
       *
       * 砖块和人物同色系：人物实心 currentColor，砖用同一颜色的两档透明度，
       * 所以在青色/紫色等任意强调色下都成立。墙底用固定深色挡住后面的腿。
       */
      '.dshSplitWs_masonBody{fill:currentColor}',
      '.dshSplitWs_masonEye{fill:var(--dshSplitWs-mason-base,#0a1220)}',
      '.dshSplitWs_masonWall{opacity:0}',
      '.dshSplitWs_masonBrickBase{fill:var(--dshSplitWs-mason-base,#0a1220)}',
      '.dshSplitWs_masonBrickShadow{fill:var(--dshSplitWs-mason-base,#0a1220)}',
      '.dshSplitWs_masonBrick{opacity:0}',
      '.dshSplitWs_masonBrickTop{fill:currentColor;opacity:.55}',
      '.dshSplitWs_masonBrickFace{fill:currentColor;opacity:.38}',
      '.dshSplitWs_masonSweatLayer{opacity:0}',
      '.dshSplitWs_masonZzz{display:none}',
      '.dshSplitWs_graphCard[data-running="false"] .dshSplitWs_masonZzz{display:block;fill:#ffffff;transform-box:fill-box;transform-origin:50% 50%;animation:dshSplitWsMasonZzz 2.4s ease-out infinite;animation-delay:var(--zzz-delay,0s)}',
      '.dshSplitWs_masonSweat{fill:#e9feff;opacity:0}',
      /*
       * 运行中才挂动画。动画时间轴固定 5.6 秒：
       *   - 0.35s 起每 0.45s 落一块砖，共七块（最后一块 3.05s）；
       *   - 4.15–4.55s 整面墙淡出；
       *   - 4.55s 之后空墙等下一轮。
       * 每块砖的出现时刻由内联的 --brick-delay 错开，共用同一条 keyframes。
       */
      '.dshSplitWs_graphCard[data-running=true] .dshSplitWs_masonBack{animation:dshSplitWsMasonPress 5.3s linear infinite}',
      '.dshSplitWs_graphCard[data-running=true] .dshSplitWs_masonWall{animation:dshSplitWsMasonWallCycle 5.3s linear infinite}',
      '.dshSplitWs_graphCard[data-running=true] .dshSplitWs_masonBrick{animation-name:var(--brick-anim,dshSplitWsMasonBrick0);animation-duration:5.3s;animation-timing-function:linear;animation-iteration-count:infinite;animation-fill-mode:both}',
      '.dshSplitWs_graphCard[data-running=true] .dshSplitWs_masonSweatLayer{animation:dshSplitWsMasonSweatWindow 5.3s linear infinite}',
      '.dshSplitWs_graphCard[data-running=true] .dshSplitWs_masonSweat{animation:dshSplitWsMasonSweat 1.5s linear infinite;animation-delay:var(--sweat-delay,0s)}',
      '.dshSplitWs_graphCard[data-running=true] .dshSplitWs_masonEye{animation:dshSplitWsMasonBlink 2.9s steps(1,end) infinite}',
      // 运行中的小人亮起，和原来的静态点亮规则一致。
      '.dshSplitWs_graphCard[data-running=true] .dshSplitWs_graphCardAgent > svg:first-child{opacity:1}',
      '.dshSplitWs_graphCard[data-running=true] .dshSplitWs_graphCardAgent::before{background:var(--dshSplitWs-accent);opacity:.55}',
      '.dshSplitWs_graphCard[data-running=true] .dshSplitWs_graphCardAgent svg{filter:drop-shadow(0 0 5px currentColor)}',
      '.dshSplitWs_graphCard:hover{border-color:var(--dshSplitWs-accent)}',
      '.dshSplitWs_graphCard[data-running=true]{border-color:var(--dshSplitWs-accent)}',
      // 从左侧拖进来、还没连线的卡片：虚线边框，和已经进入树的实线卡片区分开。
      '.dshSplitWs_graphCard[data-staged=true]{border-style:dashed;border-color:var(--dshSplitWs-accent)}',
      '.dshSplitWs_graphCard[data-staged=true] .dshSplitWs_graphCardTitle{padding-right:16px}',
      '.dshSplitWs_graphCardWorkspace{font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.dshSplitWs_graphCardTitle{font-size:13px;line-height:19px;font-weight:550;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}',
      '.dshSplitWs_graphCardMeta{display:flex;align-items:center;gap:6px;margin-top:auto;font-size:11px;line-height:16px;flex-wrap:wrap}',
      '.dshSplitWs_graphCardRunning{color:var(--dshSplitWs-accent)}',
      '.dshSplitWs_graphCardStaged{color:var(--dshSplitWs-accent)}',
      // 目标/审核状态徽标：同一套胶囊，颜色由 data-tone 决定。
      '.dshSplitWs_graphCardState{flex:none;padding:0 6px;border:1px solid currentColor;border-radius:999px;font-size:10px;line-height:14px;opacity:.92}',
      '.dshSplitWs_graphPickerCardState{flex:none;margin-left:auto;padding:0 5px;border:1px solid currentColor;border-radius:999px;font-size:9px;line-height:13px;opacity:.9}',
      '.dshSplitWs_graphCardState[data-tone=running],.dshSplitWs_graphPickerCardState[data-tone=running]{color:#5ee7ff}',
      '.dshSplitWs_graphCardState[data-tone=paused],.dshSplitWs_graphPickerCardState[data-tone=paused]{color:#ffd166}',
      '.dshSplitWs_graphCardState[data-tone=blocked],.dshSplitWs_graphPickerCardState[data-tone=blocked]{color:#ff7a8a}',
      '.dshSplitWs_graphCardState[data-tone=complete],.dshSplitWs_graphPickerCardState[data-tone=complete]{color:#6ef0b8}',
      '.dshSplitWs_graphCardState[data-tone=review],.dshSplitWs_graphPickerCardState[data-tone=review]{color:#c4a7ff;background:rgba(167,139,250,.1)}',
      /*
       * 卡片右上角的动作区：改名 / 移出画布 / 删除。
       *
       * 三个按钮放进同一个纵向容器，谁出现谁消失都不需要重算「下一个放第几行」；
       * 平时淡一点，悬停卡片或键盘聚焦时整块变清楚。
       */
      '.dshSplitWs_graphCardActions{position:absolute;top:5px;right:5px;z-index:2;display:flex;flex-direction:row;align-items:center;gap:4px;opacity:.72;transition:opacity .12s ease}',
      '.dshSplitWs_graphCard:hover .dshSplitWs_graphCardActions,.dshSplitWs_graphCardActions:focus-within{opacity:1}',
      '.dshSplitWs_graphCardRename{width:18px;height:18px;padding:0;border:0;border-radius:50%;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);display:flex;align-items:center;justify-content:center;cursor:pointer}',
      '.dshSplitWs_graphCardRename:hover{color:var(--dshSplitWs-accent);background:var(--dsw-alias-bg-layer-1)}',
      '.dshSplitWs_graphCardRename:focus-visible{outline:2px solid var(--dshSplitWs-accent);outline-offset:1px}',
      '.dshSplitWs_graphCardWorkNote{width:18px;height:18px;padding:0;border:0;border-radius:50%;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);display:flex;align-items:center;justify-content:center;cursor:pointer}',
      '.dshSplitWs_graphCardWorkNote:hover{color:var(--dshSplitWs-accent);background:var(--dsw-alias-bg-layer-1)}',
      '.dshSplitWs_graphCardWorkNote:focus-visible{outline:2px solid var(--dshSplitWs-accent);outline-offset:1px}',
      // 待连线卡片的「移出画布」。
      '.dshSplitWs_graphCardRemove{width:18px;height:18px;padding:0;border:0;border-radius:50%;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);display:flex;align-items:center;justify-content:center;cursor:pointer}',
      '.dshSplitWs_graphCardRemove:hover{color:var(--dsw-alias-label-primary)}',
      '.dshSplitWs_graphCardRemove:focus-visible{outline:2px solid var(--dshSplitWs-accent);outline-offset:1px}',
      '.dshSplitWs_graphCardDelete{width:18px;height:18px;padding:0;border:0;border-radius:50%;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);display:flex;align-items:center;justify-content:center;cursor:pointer}',
      '.dshSplitWs_graphCardDelete:hover{color:var(--dsw-alias-state-error-primary);background:rgba(255,77,109,.15)}',
      // 出线端口：右边缘中点上那个圆点，拖动起点。命中区比看上去大（14px），
      // 因为 6px 的圆在触控板上很难一次按准。
      '.dshSplitWs_graphPort{position:absolute;right:-7px;top:50%;transform:translateY(-50%);width:14px;height:14px;padding:0;border:.5px solid var(--dsw-alias-border-l2);border-radius:50%;background:var(--dsw-alias-bg-base);cursor:crosshair;touch-action:none}',
      '.dshSplitWs_graphCard:hover .dshSplitWs_graphPort{border-color:var(--dshSplitWs-accent);background:var(--dshSplitWs-accent)}',
      '.dshSplitWs_graphPort:focus-visible{outline:2px solid var(--dshSplitWs-accent);outline-offset:1px}',
      '.dshSplitWs_graphEmpty{position:absolute;left:0;top:0;right:0;bottom:0;display:flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-secondary)}',
      // ── 设计模式：科幻主题 ──
      // 只作用在 `.dshSplitWs_graphWrap` 内部；平铺模式与插件其它部分完全不受影响。
      // 深色底 + 青/紫霓虹，卡片带发光边框与入场动效；文字用固定浅色，因此在浅色
      // 主题下这块画布也保持一致（它本来就是一块“控制台”，不是文档区）。
      '.dshSplitWs_graphWrap{--sw-neon:#5ee7ff;--sw-neon-2:#a78bfa;--sw-line:rgba(94,231,255,.2);--sw-glow:rgba(94,231,255,.35);--sw-bg:#070b14;--sw-text:#dff4ff;--sw-muted:#7c98b3;--sw-card:linear-gradient(155deg,rgba(18,32,52,.94),rgba(8,14,24,.96));position:relative;color:var(--sw-text);background:radial-gradient(900px 420px at 88% -12%,rgba(94,231,255,.12),transparent 62%),radial-gradient(640px 380px at 104% 52%,rgba(255,122,217,.08),transparent 62%),radial-gradient(760px 460px at -8% 108%,rgba(167,139,250,.12),transparent 60%),var(--sw-bg)}',
      '.dshSplitWs_graphBar{position:relative;z-index:1;color:var(--sw-muted);background:linear-gradient(180deg,rgba(10,18,32,.86),rgba(10,18,32,.32))}',
      '.dshSplitWs_graphBar::after{content:"";position:absolute;left:0;right:0;bottom:0;height:1px;background:linear-gradient(90deg,transparent,var(--sw-neon),var(--sw-neon-2),#ff7ad9,transparent);opacity:.55}',
      '.dshSplitWs_graphReject{color:#ff6b8a;text-shadow:0 0 10px rgba(255,107,138,.45)}',
      '.dshSplitWs_graphDegraded{color:#ffc46b}',
      '.dshSplitWs_graphBody{position:relative;z-index:1}',
      '.dshSplitWs_graphScroll{background-image:radial-gradient(circle,rgba(94,231,255,.13) 1px,transparent 1px);background-size:22px 22px;background-attachment:local}',
      '.dshSplitWs_graphScroll[data-drop=true]{outline:1px dashed rgba(94,231,255,.7);outline-offset:-5px;box-shadow:inset 0 0 42px rgba(94,231,255,.10);animation:dshSplitWsDropPulse 1.4s ease-in-out infinite}',
      // 左侧选择器：深色玻璃面板，标题带一枚呼吸光点。
      '.dshSplitWs_graphPicker{width:236px;border-right:1px solid var(--sw-line);background:linear-gradient(180deg,rgba(10,18,32,.92),rgba(6,11,20,.94));backdrop-filter:blur(6px)}',
      '.dshSplitWs_graphPickerHead{border-bottom:1px solid var(--sw-line);background:linear-gradient(180deg,rgba(94,231,255,.06),transparent)}',
      '.dshSplitWs_graphPickerTitle{color:var(--sw-text);font-size:11px;letter-spacing:.16em;text-transform:uppercase}',
      '.dshSplitWs_graphPickerTitle::before{content:"";display:inline-block;width:6px;height:6px;margin-right:8px;border-radius:50%;background:var(--sw-neon);box-shadow:0 0 10px var(--sw-neon);vertical-align:1px;animation:dshSplitWsBlink 2.4s ease-in-out infinite}',
      '.dshSplitWs_graphPickerHint{color:var(--sw-muted);font-size:10.5px;letter-spacing:.03em}',
      '.dshSplitWs_graphPickerGroup{margin-bottom:2px}',
      '.dshSplitWs_graphPickerGroupHead{padding:5px 5px 5px 8px;border-radius:8px;color:var(--sw-text);font-size:11.5px;letter-spacing:.05em;transition:background .18s ease,box-shadow .18s ease}',
      '.dshSplitWs_graphPickerGroupHead:hover{background:color-mix(in srgb,var(--pick-accent,var(--sw-neon)) 12%,transparent);box-shadow:inset 0 0 18px color-mix(in srgb,var(--pick-accent,var(--sw-neon)) 10%,transparent)}',
      '.dshSplitWs_graphPickerGroupAction{color:var(--sw-muted);opacity:.7}',
      '.dshSplitWs_graphPickerGroupAction:hover{opacity:1;color:var(--sw-text);background:color-mix(in srgb,var(--pick-accent,var(--sw-neon)) 16%,transparent);box-shadow:inset 0 0 10px color-mix(in srgb,var(--pick-accent,var(--sw-neon)) 12%,transparent)}',
      '.dshSplitWs_graphPickerGroupAction:focus-visible{outline-color:var(--pick-accent,var(--sw-neon))}',
      '.dshSplitWs_graphPickerGroupAction:disabled{opacity:.3;box-shadow:none}',
      '.dshSplitWs_graphPickerGroupOpen .dshSplitWs_graphPickerChevron{transform:rotate(90deg)}',
      '.dshSplitWs_graphPickerChevron{color:var(--pick-accent,var(--sw-neon));transition:transform .22s ease;filter:drop-shadow(0 0 4px var(--sw-glow))}',
      '.dshSplitWs_graphPickerGroupLabel{font-weight:600}',
      '.dshSplitWs_graphPickerDot{flex:none;width:4px;height:4px;border-radius:50%;background:var(--sw-neon-2);box-shadow:0 0 8px rgba(167,139,250,.7);opacity:.8}',
      '.dshSplitWs_graphPickerItems{padding:4px 0 8px;animation:dshSplitWsFadeIn .24s ease both}',
      // 会话卡片：左侧一道霓虹竖线，悬停轻微上浮并扫过一道光。
      '.dshSplitWs_graphPickerItem{position:relative;display:flex;flex-direction:column;gap:3px;margin:0 0 6px 10px;padding:9px 10px 8px;border:1px solid rgba(94,231,255,.16);border-radius:10px;background:linear-gradient(150deg,rgba(18,32,52,.85),rgba(8,14,24,.9));box-shadow:0 4px 14px rgba(0,0,0,.3),inset 0 0 18px rgba(94,231,255,.04);align-items:stretch;cursor:grab;user-select:none;overflow:hidden;transition:transform .18s ease,border-color .18s ease,box-shadow .18s ease;animation:dshSplitWsCardIn .26s cubic-bezier(.2,.8,.2,1) backwards}',
      // 每张会话卡片右上角的删除入口：普通会话、空白会话、员工目标统一走这里。
      '.dshSplitWs_graphPickerActions{position:absolute;top:4px;right:4px;z-index:2;display:flex;align-items:center;gap:3px;opacity:.75;transition:opacity .12s ease}',
      '.dshSplitWs_graphPickerItem:hover .dshSplitWs_graphPickerActions,.dshSplitWs_graphPickerActions:focus-within{opacity:1}',
      '.dshSplitWs_graphPickerRename{width:18px;height:18px;padding:0;border:0;border-radius:5px;background:rgba(94,231,255,.08);color:var(--dsw-alias-label-secondary);display:flex;align-items:center;justify-content:center;cursor:pointer}',
      '.dshSplitWs_graphPickerRename:hover{background:rgba(94,231,255,.2);color:var(--dshSplitWs-accent,var(--sw-neon))}',
      '.dshSplitWs_graphPickerRename:focus-visible{outline:2px solid var(--dshSplitWs-accent);outline-offset:1px}',
      '.dshSplitWs_graphPickerDelete{width:18px;height:18px;padding:0;border:0;border-radius:5px;background:rgba(255,77,109,.08);color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}',
      '.dshSplitWs_graphPickerDelete:hover{background:rgba(255,77,109,.2);color:var(--dsw-alias-state-error-primary)}',
      /*
       * 两个动作按钮并排占约 39px，标题/工作区那一行要给它让位，否则长名字会被
       * 按钮压住（`overflow:hidden` 会直接裁掉，而不是显示省略号）。
       */
      '.dshSplitWs_graphPickerCardTopWithDelete{padding-right:44px}',
      '.dshSplitWs_graphPickerItem::before{content:"";position:absolute;left:0;top:8px;bottom:8px;width:2px;border-radius:2px;background:var(--pick-accent,var(--sw-neon));opacity:.75;box-shadow:0 0 10px var(--pick-accent,var(--sw-glow))}',
      '.dshSplitWs_graphPickerItem::after{content:"";position:absolute;right:-30%;top:-60%;width:60%;height:220%;background:linear-gradient(90deg,transparent,rgba(94,231,255,.10),transparent);transform:rotate(18deg);opacity:0;transition:opacity .2s ease;pointer-events:none}',
      '.dshSplitWs_graphPickerItem:hover{transform:translateY(-1px);border-color:var(--pick-accent,var(--sw-neon));box-shadow:0 8px 22px rgba(0,0,0,.42),0 0 18px color-mix(in srgb,var(--pick-accent,var(--sw-neon)) 25%,transparent),inset 0 0 20px color-mix(in srgb,var(--pick-accent,var(--sw-neon)) 8%,transparent)}',
      '.dshSplitWs_graphPickerItem:hover::after{opacity:1}',
      '.dshSplitWs_graphPickerItem:active{cursor:grabbing;transform:scale(.985)}',
      '.dshSplitWs_graphPickerItem:focus-visible{outline:2px solid var(--sw-neon);outline-offset:2px}',
      '.dshSplitWs_graphPickerCardTop{display:flex;align-items:center;gap:6px;min-width:0}',
      '.dshSplitWs_graphPickerCardWorkspace{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--sw-muted);font-size:9.5px;line-height:14px;letter-spacing:.14em;text-transform:uppercase}',
      '.dshSplitWs_graphPickerCardRun{flex:none;width:5px;height:5px;border-radius:50%;background:var(--sw-neon);box-shadow:0 0 8px var(--sw-neon);animation:dshSplitWsBlink 1.8s ease-in-out infinite}',
      '.dshSplitWs_graphPickerCardTitle{color:var(--sw-text);font-size:12.5px;line-height:18px;font-weight:600;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}',
      '.dshSplitWs_graphPickerCardHint{display:flex;align-items:center;gap:4px;color:var(--sw-muted);font-size:10px;line-height:14px;opacity:.75}',
      '.dshSplitWs_graphPickerCardHintText{flex:1;min-width:0}',
      '.dshSplitWs_graphPickerCardArrow{flex:none;color:var(--pick-accent,var(--sw-neon));opacity:.72;transition:transform .18s ease,opacity .18s ease}',
      '.dshSplitWs_graphPickerItem:hover .dshSplitWs_graphPickerCardArrow{transform:translate(1px,-1px);opacity:1}',
      '.dshSplitWs_graphPickerEmpty{color:var(--sw-muted);letter-spacing:.03em}',
      '.dshSplitWs_graphPickerScroll{scrollbar-width:thin;scrollbar-color:rgba(94,231,255,.25) transparent}',
      '.dshSplitWs_graphPickerScroll::-webkit-scrollbar,.dshSplitWs_graphScroll::-webkit-scrollbar{width:8px;height:8px}',
      '.dshSplitWs_graphPickerScroll::-webkit-scrollbar-thumb,.dshSplitWs_graphScroll::-webkit-scrollbar-thumb{background:rgba(94,231,255,.22);border-radius:8px}',
      '.dshSplitWs_graphPickerScroll::-webkit-scrollbar-track,.dshSplitWs_graphScroll::-webkit-scrollbar-track{background:transparent}',
      // 画布卡片：霓虹边框、顶部一道细光、悬停上浮发光。
      '.dshSplitWs_graphCard{border:1px solid rgba(94,231,255,.22);border-radius:12px;background:var(--sw-card);color:var(--sw-text);box-shadow:0 10px 28px rgba(0,0,0,.35),inset 0 0 24px rgba(94,231,255,.04);transition:transform .18s ease,border-color .18s ease,box-shadow .18s ease;animation:dshSplitWsCardIn .28s cubic-bezier(.2,.8,.2,1) backwards}',
      '.dshSplitWs_graphCard::before{content:"";position:absolute;left:10px;right:10px;top:0;height:1px;background:linear-gradient(90deg,transparent,var(--card-accent,var(--sw-neon)),transparent);opacity:.5;pointer-events:none}',
      '.dshSplitWs_graphCard:hover{transform:translateY(-2px);border-color:var(--card-accent,var(--sw-neon));box-shadow:0 14px 32px rgba(0,0,0,.45),0 0 24px color-mix(in srgb,var(--card-accent,var(--sw-neon)) 25%,transparent)}',
      '.dshSplitWs_graphCard[data-running=true]{border-color:var(--card-accent,var(--sw-neon));box-shadow:0 10px 28px rgba(0,0,0,.4),0 0 22px color-mix(in srgb,var(--card-accent,var(--sw-neon)) 28%,transparent)}',
      '.dshSplitWs_graphCard[data-staged=true]{border-style:dashed;border-color:rgba(167,139,250,.6);box-shadow:0 10px 28px rgba(0,0,0,.38),0 0 20px rgba(167,139,250,.12);animation:dshSplitWsCardIn .28s cubic-bezier(.2,.8,.2,1) backwards,dshSplitWsStaged 2.6s ease-in-out infinite}',
      '.dshSplitWs_graphCardWorkspace{color:var(--sw-muted);font-size:9.5px;line-height:14px;letter-spacing:.14em;text-transform:uppercase}',
      '.dshSplitWs_graphCardTitle{color:var(--sw-text);font-size:13px;line-height:19px}',
      '.dshSplitWs_graphCardMeta{color:var(--sw-muted)}',
      '.dshSplitWs_graphCardRunning{color:var(--sw-neon)}',
      '.dshSplitWs_graphCardStaged{color:var(--sw-neon-2);text-shadow:0 0 8px rgba(167,139,250,.5)}',
      // 左侧像素小人：用赛博主题的青色；运行中沿竖线加一段渐隐光，和运行边框同色。
      '.dshSplitWs_graphWrap .dshSplitWs_graphCardAgent{color:var(--card-accent,var(--sw-neon))}',
      '.dshSplitWs_graphWrap .dshSplitWs_graphCardAgent > svg:first-child{opacity:.4}',
      '.dshSplitWs_graphWrap .dshSplitWs_graphCardAgent::before{background:var(--sw-line)}',
      '.dshSplitWs_graphWrap .dshSplitWs_graphCard[data-running=true] .dshSplitWs_graphCardAgent > svg:first-child{opacity:1}',
      '.dshSplitWs_graphWrap .dshSplitWs_graphCard[data-running=true] .dshSplitWs_graphCardAgent::before{background:linear-gradient(180deg,transparent,rgba(94,231,255,.6),transparent);opacity:1}',
      '.dshSplitWs_graphWrap .dshSplitWs_graphCard[data-running=true] .dshSplitWs_graphCardAgent svg{filter:drop-shadow(0 0 7px rgba(94,231,255,.65))}',
      '.dshSplitWs_graphWrap .dshSplitWs_graphCardAgent[data-speaking=true] > svg:first-child{opacity:1}',
      '.dshSplitWs_graphWrap .dshSplitWs_graphTalk{color:var(--sw-neon);filter:drop-shadow(0 0 4px rgba(94,231,255,.55))}',
      '.dshSplitWs_graphWrap .dshSplitWs_graphTalk:hover{color:#eef8ff;background:rgba(94,231,255,.1);filter:drop-shadow(0 0 6px rgba(94,231,255,.75))}',
      '.dshSplitWs_graphWrap .dshSplitWs_graphTalkOn{color:var(--sw-neon);filter:drop-shadow(0 0 4px rgba(94,231,255,.55))}',
      '.dshSplitWs_graphPreview{position:fixed;z-index:1000;box-sizing:border-box;padding:12px 14px;border:1px solid rgba(94,231,255,.35);border-radius:10px;background:#0b1422;color:#e7f7ff;box-shadow:0 12px 32px rgba(0,0,0,.6),0 0 18px rgba(94,231,255,.14);pointer-events:auto;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:rgba(94,231,255,.45) transparent;font-family:"Microsoft YaHei","PingFang SC","Noto Sans SC",system-ui,-apple-system,sans-serif;font-size:14px;line-height:22px;font-weight:400}',
      '.dshSplitWs_graphPreviewTitle{font-weight:500;font-size:14px;line-height:22px;color:#dff8ff;margin-bottom:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.dshSplitWs_graphPreviewRow{display:flex;gap:8px;align-items:flex-start;margin-top:8px}',
      '.dshSplitWs_graphPreviewLabel{flex:none;color:#5ee7ff;font-size:14px;line-height:22px}',
      '.dshSplitWs_graphPreviewText{min-width:0;color:#d6e9f5;font-size:14px;line-height:22px;font-weight:400;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}',
      '.dshSplitWs_graphPreviewText[data-empty=true]{color:#7c98b3}',
      '.dshSplitWs_graphPreviewEmpty{color:#7c98b3;margin-top:6px;font-size:14px;line-height:22px}',
      '.dshSplitWs_graphPreview::-webkit-scrollbar{width:8px}',
      '.dshSplitWs_graphPreview::-webkit-scrollbar-track{background:transparent}',
      '.dshSplitWs_graphPreview::-webkit-scrollbar-thumb{background:rgba(94,231,255,.35);border-radius:4px}',
      '.dshSplitWs_graphPreview::-webkit-scrollbar-thumb:hover{background:rgba(94,231,255,.6)}',
      '.dshSplitWs_graphCardRemove{background:rgba(94,231,255,.08);color:var(--sw-muted);border:1px solid rgba(94,231,255,.18)}',
      '.dshSplitWs_graphCardRemove:hover{background:rgba(255,107,138,.16);color:#ff8aa0;border-color:rgba(255,107,138,.5)}',
      '.dshSplitWs_graphPort{border:1px solid rgba(94,231,255,.65);background:#0b1422;box-shadow:0 0 8px rgba(94,231,255,.5);transition:transform .16s ease,box-shadow .16s ease,background .16s ease}',
      '.dshSplitWs_graphCard:hover .dshSplitWs_graphPort{background:var(--card-accent,var(--sw-neon));box-shadow:0 0 14px var(--card-accent,var(--sw-neon));transform:translateY(-50%) scale(1.15)}',
      '.dshSplitWs_graphEdge{stroke-width:1.4;filter:drop-shadow(0 0 2px rgba(255,255,255,.18))}',
      '.dshSplitWs_graphEdgeFlow{stroke-width:3.2;stroke-dasharray:2 98;stroke-linecap:round;pointer-events:none;animation:dshSplitWsFlow 1.9s linear infinite}',
      '.dshSplitWs_graphEdgePending{stroke:var(--sw-neon);stroke-dasharray:6 5;animation:dshSplitWsDash 1s linear infinite}',
      '.dshSplitWs_graphArrow{fill:var(--sw-neon);filter:drop-shadow(0 0 3px rgba(94,231,255,.4))}',
      '.dshSplitWs_graphEdgeEdit circle:first-child{fill:#0b1422;stroke:rgba(94,231,255,.5)}',
      '.dshSplitWs_graphEdgeEdit circle:not(:first-child){fill:var(--sw-neon)}',
      '.dshSplitWs_graphEdgeEdit:hover circle:first-child{fill:var(--sw-neon);stroke:var(--sw-neon)}',
      '.dshSplitWs_graphEdgeEdit:hover circle:not(:first-child){fill:#041018}',
      '.dshSplitWs_graphEdgeNote{background:rgba(9,16,28,.92);border:1px solid rgba(94,231,255,.22);color:var(--sw-muted);box-shadow:0 0 12px rgba(94,231,255,.08)}',
      '.dshSplitWs_graphEdgeEditor{background:rgba(8,14,26,.96);border-color:rgba(94,231,255,.25);box-shadow:0 16px 42px rgba(0,0,0,.5),0 0 24px rgba(94,231,255,.08);backdrop-filter:blur(8px)}',
      '.dshSplitWs_graphEdgeEditorTitle{color:var(--sw-text);letter-spacing:.04em}',
      '.dshSplitWs_graphEdgeEditorHint{color:var(--sw-muted)}',
      '.dshSplitWs_graphEdgeEditorInput{background:rgba(4,9,18,.8);border-color:rgba(94,231,255,.2);color:var(--sw-text)}',
      '.dshSplitWs_graphEdgeEditorInput:focus-visible{outline-color:var(--sw-neon)}',
      '.dshSplitWs_graphEdgeEditorActions .dshSplitWs_button{background:rgba(94,231,255,.08);border-color:rgba(94,231,255,.25);color:var(--sw-text)}',
      '.dshSplitWs_graphEdgeEditorActions .dshSplitWs_button:hover{background:rgba(94,231,255,.16)}',
      '.dshSplitWs_graphEdgeEditorActions .dshSplitWs_primary{background:linear-gradient(135deg,var(--sw-neon),var(--sw-neon-2));border-color:transparent;color:#041018;font-weight:600}',
      '.dshSplitWs_graphDiagnostic{background:rgba(9,16,28,.8);color:var(--sw-muted);border:1px solid rgba(94,231,255,.12);letter-spacing:.03em}',
      '.dshSplitWs_graphEmpty{flex-direction:column;gap:12px;color:var(--sw-muted);letter-spacing:.04em;text-align:center;padding:0 24px;pointer-events:none}',
      '.dshSplitWs_graphEmpty::before{content:"";width:42px;height:42px;border:1px dashed rgba(94,231,255,.35);border-radius:12px;box-shadow:0 0 18px rgba(94,231,255,.1);animation:dshSplitWsFloat 3s ease-in-out infinite}',
      // ── 小人砌墙动画（详见 client.graph.view.js 的 agentGlyph） ──
      // 砖：落下 2px 并淡入；之后一直可见，由上层 wall 的淡出统一收尾。
      // 砖：出现之前一直透明，出现后保持到墙淡出。每条 keyframes 对应一块砖，
      // 百分比就是它的落定时刻（1.5s / 1.95s / … / 4.2s，周期 6.5s）。
      '@keyframes dshSplitWsMasonBrick0{0%,17.7%{opacity:0;transform:translateY(-2px)}18.9%{opacity:1;transform:translateY(0)}100%{opacity:1;transform:translateY(0)}}',
      '@keyframes dshSplitWsMasonBrick1{0%,26.2%{opacity:0;transform:translateY(-2px)}27.4%{opacity:1;transform:translateY(0)}100%{opacity:1;transform:translateY(0)}}',
      '@keyframes dshSplitWsMasonBrick2{0%,34.7%{opacity:0;transform:translateY(-2px)}35.9%{opacity:1;transform:translateY(0)}100%{opacity:1;transform:translateY(0)}}',
      '@keyframes dshSplitWsMasonBrick3{0%,43.1%{opacity:0;transform:translateY(-2px)}44.3%{opacity:1;transform:translateY(0)}100%{opacity:1;transform:translateY(0)}}',
      '@keyframes dshSplitWsMasonBrick4{0%,51.6%{opacity:0;transform:translateY(-2px)}52.8%{opacity:1;transform:translateY(0)}100%{opacity:1;transform:translateY(0)}}',
      '@keyframes dshSplitWsMasonBrick5{0%,60.1%{opacity:0;transform:translateY(-2px)}61.3%{opacity:1;transform:translateY(0)}100%{opacity:1;transform:translateY(0)}}',
      '@keyframes dshSplitWsMasonBrick6{0%,68.6%{opacity:0;transform:translateY(-2px)}69.8%{opacity:1;transform:translateY(0)}100%{opacity:1;transform:translateY(0)}}',
      // 墙：砌满后整面墙往下沉 3px 并淡出。
      // 汗滴：向下淌 4px 并淡出；横向摆动靠 --sweat-sway。
      // 汗滴只在砌墙那一段露出来：1.0s 开始淡入、3.7s 淡出，其余时间整组隐藏。
      // 眨眼：每 2.9 秒闭一次，用 steps 让它保持像素感。
      // 用力：每块砖落定时整个人物往下压 1px（七次脉冲，对齐砖的出现节拍）。
      // 说明徽标：只占一个小胶囊，不再铺开正文压住卡片；悬停看全文，点击打开编辑面板。
      '.dshSplitWs_graphEdgeNote{display:flex;align-items:center;gap:5px;max-width:none;overflow:visible;padding:2px 8px;border-radius:999px;background:rgba(9,16,28,.92);border:1px solid rgba(94,231,255,.22);color:var(--sw-muted);font-size:10px;line-height:14px;white-space:nowrap;cursor:pointer;pointer-events:auto;box-shadow:0 0 12px rgba(94,231,255,.08);transition:color .15s ease,border-color .15s ease,box-shadow .15s ease,transform .15s ease}',
      '.dshSplitWs_graphEdgeNote:hover{color:var(--sw-text);border-color:var(--sw-neon);box-shadow:0 0 16px rgba(94,231,255,.22);transform:translate(-50%,-50%) scale(1.04)}',
      '.dshSplitWs_graphEdgeNote:focus-visible{outline:2px solid var(--sw-neon);outline-offset:2px}',
      '.dshSplitWs_graphEdgeNoteDot{flex:none;width:4px;height:4px;border-radius:50%;background:currentColor;box-shadow:0 0 6px currentColor}',
      '.dshSplitWs_graphEdgeNoteText{letter-spacing:.04em}',
      `
/* ══════════════════════════════════════════════════════════════════
   科幻主题：平铺面板（深色控制台）
   - 只在 .dshSplitWs_root 内覆盖 token，主界面其它区域不受影响；
   - 用完整深色主题 token 让共享会话内容也切到深色；
   - 动效只有：边框流光、活动窗格呼吸、菱形节点呼吸、顶栏左右扫光。
   ══════════════════════════════════════════════════════════════════ */
.dshSplitWs_root{
  --dsw-static-amber-100:#fef5e7;--dsw-static-amber-400:#f7ad31;--dsw-static-amber-500:#f59e0b;--dsw-static-amber-600:#dd8629;--dsw-static-amber-900:#27241f;--dsw-static-blue-100:#dbeafe;--dsw-static-blue-300:#93c5fd;--dsw-static-blue-400:#60a5fa;--dsw-static-blue-450:#4d93f8;--dsw-static-blue-500:#3b82f6;--dsw-static-blue-50:#eff6ff;--dsw-static-blue-50p:#eaf3ff;--dsw-static-blue-600:#2563eb;--dsw-static-blue-75:#e5f0ff;--dsw-static-blue-800:#1e40af;--dsw-static-blue-900:#0e3074;--dsw-static-blue-950:#172554;--dsw-static-deepseek-100:#e4edfd;--dsw-static-deepseek-200:#d3e2ff;--dsw-static-deepseek-300:#b7c8fe;--dsw-static-deepseek-400:#7aaaff;--dsw-static-deepseek-450:#5686fe;--dsw-static-deepseek-500:#4176e6;--dsw-static-deepseek-50:#edf3fe;--dsw-static-deepseek-600:#4868b2;--dsw-static-deepseek-700-delete:#2f4c8f;--dsw-static-deepseek-800:#34415b;--dsw-static-deepseek-900:#283142;--dsw-static-green-100:#e6faed;--dsw-static-green-400:#4ed17e;--dsw-static-green-500:#22c55e;--dsw-static-green-500-a08:#22c55e14;--dsw-static-green-500-a12:#22c55e1f;--dsw-static-green-900:#233c2c;--dsw-static-neutral-00:#fff;--dsw-static-neutral-1000:#000;--dsw-static-neutral-100:#f5f5f5;--dsw-static-neutral-150:#ededed;--dsw-static-neutral-200:#e5e5e5;--dsw-static-neutral-250:#dcdcdc;--dsw-static-neutral-300:#d4d4d4;--dsw-static-neutral-400:#a2a4a6;--dsw-static-neutral-500:#7f8287;--dsw-static-neutral-50:#fafafa;--dsw-static-neutral-550:#65676b;--dsw-static-neutral-600:#545557;--dsw-static-neutral-700:#3c3c3d;--dsw-static-neutral-800:#292929;--dsw-static-neutral-850:#212123;--dsw-static-neutral-900:#0f0f0f;--dsw-static-neutral-bluish-00:#fff;--dsw-static-neutral-bluish-1000:#0f1115;--dsw-static-neutral-bluish-100:#ebeef2;--dsw-static-neutral-bluish-150:#e9ecf2;--dsw-static-neutral-bluish-200:#e1e5ee;--dsw-static-neutral-bluish-300:#cfd3d6;--dsw-static-neutral-bluish-400:#adb2b8;--dsw-static-neutral-bluish-500:#979da6;--dsw-static-neutral-bluish-50:#f9fafb;--dsw-static-neutral-bluish-600:#81858c;--dsw-static-neutral-bluish-60:#f9fafb;--dsw-static-neutral-bluish-700:#61666b;--dsw-static-neutral-bluish-750:#43454a;--dsw-static-neutral-bluish-75:#f1f3f5;--dsw-static-neutral-bluish-800:#353638;--dsw-static-neutral-bluish-850:#2c2c2e;--dsw-static-neutral-bluish-875:#232324;--dsw-static-neutral-bluish-900:#1b1b1c;--dsw-static-neutral-bluish-950:#151517;--dsw-static-red-100:#fee2e2;--dsw-static-red-400:#f25a5a;--dsw-static-red-400-a12:#f25a5a1f;--dsw-static-red-500:#ef4444;--dsw-static-red-50:#fef2f2;--dsw-static-red-600:#ec1313;--dsw-static-red-600-a08:#ec131314;--dsw-static-red-900:#570c0c;--dsw-alias-bg-base:var(--dsw-static-neutral-bluish-950);--dsw-alias-bg-document-preview:var(--dsw-static-neutral-bluish-950);--dsw-alias-bg-document-selection:color-mix(in srgb, var(--dsw-static-blue-500) 40%, transparent);--dsw-alias-label-document-preview:var(--dsw-static-neutral-bluish-300);--dsw-alias-bg-layer-1:var(--dsw-static-neutral-bluish-875);--dsw-alias-bg-layer-2:var(--dsw-static-neutral-bluish-850);--dsw-alias-bg-layer-3:var(--dsw-static-neutral-bluish-800);--dsw-alias-bg-mask-1:#00000080;--dsw-alias-bg-mask-2:#0003;--dsw-alias-bg-mask-3:#0000007a;--dsw-alias-bg-mask-photo:#000000e0;--dsw-alias-bg-mask-drop:#272730b3;--dsw-alias-bg-module-platform:var(--dsw-static-neutral-bluish-800);--dsw-alias-bg-multi-select:var(--dsw-static-neutral-850);--dsw-alias-bg-overlay:var(--dsw-static-neutral-bluish-700);--dsw-alias-bg-skeleton:#ffffff14;--dsw-alias-border-inverted2:#ffffff14;--dsw-alias-border-inverted:#ffffff0f;--dsw-alias-border-l1:#ffffff0f;--dsw-alias-border-l2-darkmode-thin:#ffffff0f;--dsw-alias-border-l2:#ffffff1f;--dsw-alias-border-l3:#ffffff29;--dsw-alias-border-l4:#fff3;--dsw-alias-brand-primary-invert:var(--dsw-static-neutral-bluish-50);--dsw-alias-brand-primary-new-colorprimary-new-color:var(--dsw-static-deepseek-450);--dsw-alias-brand-primary:var(--dsw-static-neutral-bluish-50);--dsw-alias-brand-text:var(--dsw-static-neutral-bluish-50);--dsw-alias-button-contrast-fill:var(--dsw-static-neutral-bluish-50);--dsw-alias-button-elevated-fill:var(--dsw-static-neutral-bluish-750);--dsw-alias-button-floating-fill:var(--dsw-static-neutral-bluish-850);--dsw-alias-button-floating-hover:var(--dsw-static-neutral-bluish-800);--dsw-alias-button-ghost-active-border:var(--dsw-static-neutral-bluish-600);--dsw-alias-button-ghost-active-fill:var(--dsw-static-neutral-bluish-750);--dsw-alias-button-ghost-active-hover:var(--dsw-static-neutral-bluish-700);--dsw-alias-button-info-fill:var(--dsw-static-deepseek-400);--dsw-alias-button-info-hover:var(--dsw-static-deepseek-500);--dsw-alias-button-primary-dimmed:var(--dsw-static-neutral-bluish-750);--dsw-alias-button-primary-fill:var(--dsw-alias-brand-primary);--dsw-alias-button-primary-hover:var(--dsw-static-neutral-bluish-100);--dsw-alias-button-tool-bar-fill-invisible:#1f1f1f5c;--dsw-alias-button-tool-bar-fill:#54555780;--dsw-alias-button-tool-bar-hover:#54555799;--dsw-alias-interactive-bg-active:#ffffff24;--dsw-alias-interactive-bg-hover-accent:#ffffff3d;--dsw-alias-interactive-bg-hover-danger:#f25a5a26;--dsw-alias-interactive-bg-hover-solid:var(--dsw-static-neutral-bluish-800);--dsw-alias-interactive-bg-hover:#ffffff14;--dsw-alias-label-caption:var(--dsw-static-neutral-bluish-600);--dsw-alias-label-deep-diving:color-mix(in srgb, var(--dsw-static-deepseek-450) 55%, var(--dsw-static-neutral-bluish-400));--dsw-alias-label-deep-diving-shimmer:color-mix(in srgb, var(--dsw-static-blue-300) 65%, var(--dsw-static-deepseek-400));--dsw-alias-label-dimmed:var(--dsw-static-neutral-bluish-750);--dsw-alias-label-primary-bluish:var(--dsw-static-neutral-bluish-50);--dsw-alias-label-primary-dimmed:var(--dsw-static-neutral-bluish-100);--dsw-alias-label-primary-foreground:var(--dsw-static-neutral-bluish-1000);--dsw-alias-label-primary-inverted:var(--dsw-static-neutral-bluish-800);--dsw-alias-label-primary:var(--dsw-static-neutral-bluish-50);--dsw-alias-label-secondary:var(--dsw-static-neutral-bluish-300);--dsw-alias-label-shimmer:color-mix(in srgb, var(--dsw-static-neutral-00) 45%, transparent);--dsw-alias-label-tertiary:var(--dsw-static-neutral-bluish-400);--dsw-alias-menu-icon:var(--dsw-alias-label-primary-dimmed);--dsw-alias-link:var(--dsw-static-deepseek-400);--dsw-alias-markdown-citation:var(--dsw-static-neutral-bluish-800);--dsw-alias-markdown-code-block-banner:var(--dsw-static-neutral-bluish-850);--dsw-alias-markdown-code-block:var(--dsw-static-neutral-bluish-900);--dsw-alias-markdown-code-segment-selected:var(--dsw-static-neutral-bluish-800);--dsw-alias-markdown-code-segment-unselected:var(--dsw-static-neutral-bluish-900);--dsw-alias-markdown-inline-code:var(--dsw-static-neutral-800);--dsw-alias-markdown-placeholder:var(--dsw-static-neutral-bluish-850);--dsw-alias-markdown-tag:var(--dsw-static-neutral-bluish-850);--dsw-alias-scrollbar-bg-l1:var(--dsw-static-neutral-700);--dsw-alias-scrollbar-bg-l2:var(--dsw-static-neutral-600);--dsw-alias-scrollbar-hover-l1:var(--dsw-static-neutral-600);--dsw-alias-scrollbar-hover-l2:var(--dsw-static-neutral-550);--dsw-alias-state-business-primary:var(--dsw-static-deepseek-400);--dsw-alias-state-business-tertiary:var(--dsw-static-deepseek-800);--dsw-alias-code-diff-added:var(--dsw-static-green-500-a12);--dsw-alias-code-diff-deleted:var(--dsw-static-red-400-a12);--dsw-alias-file-diff-added-bg:#1f3124;--dsw-alias-file-diff-added-gutter:#132016;--dsw-alias-file-diff-added-marker:#41c977;--dsw-alias-file-diff-deleted-bg:#3c1f1b;--dsw-alias-file-diff-deleted-gutter:#28130e;--dsw-alias-file-diff-deleted-marker:#fa423e;--dsw-alias-state-error-primary:var(--dsw-static-red-400);--dsw-alias-state-error-secondary:var(--dsw-static-red-400);--dsw-alias-state-idle-primary:var(--dsw-static-neutral-600);--dsw-alias-state-success-primary:var(--dsw-static-green-500);--dsw-alias-state-success-secondary:var(--dsw-static-green-400);--dsw-alias-state-success-tertiary:var(--dsw-static-green-900);--dsw-alias-state-warn-label:var(--dsw-static-amber-600);--dsw-alias-state-warn-primary:var(--dsw-static-amber-500);--dsw-alias-state-warn-secondary:var(--dsw-static-amber-400);--dsw-alias-state-warn-tertiary:var(--dsw-static-amber-900);--dsw-alias-switch-thumb:var(--dsw-static-neutral-bluish-400);--dsw-alias-toast-bg:var(--dsw-static-neutral-bluish-750);--dsw-alias-toast-label:var(--dsw-static-neutral-bluish-00);--dsw-alias-turn-trigger-bg:var(--dsw-alias-interactive-bg-hover);--dsw-alias-turn-trigger-bg-hover:var(--dsw-alias-interactive-bg-active);--dsw-alias-tooltip-bg:var(--dsw-static-neutral-bluish-750);--dsw-alias-tooltip-key-bg:color-mix(in srgb, var(--dsw-alias-tooltip-bg), white 18%);--dsw-specific-bubble-highlight:var(--dsw-static-neutral-bluish-750);--dsw-specific-bubble:var(--dsw-static-neutral-bluish-850);--dsw-specific-input-major:var(--dsw-static-neutral-bluish-850);--dsw-specific-login-input:var(--dsw-static-neutral-bluish-900);--dsw-menu-surface-fill:#43454a73;--dsw-alias-menu-group-header-fill:#303136f0;--dsw-specific-menu:var(--dsw-menu-surface-fill);--dsw-specific-selector:var(--dsw-static-neutral-bluish-800);--dsw-specific-sidebar-fill:var(--dsw-static-neutral-bluish-900);--dsw-specific-sidebar-nav-item-active-accent:var(--dsw-static-neutral-bluish-800);--dsw-specific-sidebar-nav-item-active:var(--dsw-static-neutral-bluish-750);--dsw-specific-sidebar-nav-item-hover:var(--dsw-static-neutral-bluish-850);--dsw-specific-tip:var(--dsw-static-neutral-bluish-800);--dsw-specific-menu:#303136f0;--dsw-alias-onboarding-card-fill:color-mix(in srgb, var(--dsw-static-neutral-bluish-850) 80%, transparent);--dsw-alias-onboarding-secondary-fill:#48494c;--dsw-alias-onboarding-checkbox-border:var(--dsw-alias-border-l2);--dsw-linear-gradient-think:linear-gradient(180deg, #151517 20.19%, #15151700 100%);--dsw-linear-think-select:linear-gradient(180deg, #232325 20.19%, #23232500 100%);--shiki-token-constant:#4dabf7;--shiki-token-string:#69db7c;--shiki-token-comment:#adb5bd;--shiki-token-keyword:#faa2c1;--shiki-token-parameter:#ffa94d;--shiki-token-function:#b197fc;--shiki-token-string-expression:#8ce99a;--shiki-token-punctuation:#ced4da;--shiki-token-link:#74c0fc;
  --dshSciNeon:#5ee7ff;
  --dshSciNeon2:#a78bfa;
  --dshSciOrange:#ff7a1a;
  --dshSciLine:#1a2b41;
  --dshSciLine2:#24425f;
  --dshSciText:#dceaf7;
  --dshSciMuted:#7c98b3;
  --dsw-alias-bg-base:#05080e;
  --dsw-alias-bg-layer-1:#0a1220;
  --dsw-alias-bg-layer-2:#0e1929;
  --dsw-alias-bg-layer-3:#122033;
  --dsw-alias-bg-layer-4:#16263b;
  --dsw-alias-bg-overlay:#0b1423;
  --dsw-alias-bg-skeleton:#ffffff10;
  --dsw-alias-border-l1:#1a2b41;
  --dsw-alias-border-l2:#24425f;
  --dsw-alias-border-l3:#2f5373;
  --dsw-alias-label-primary:#dceaf7;
  --dsw-alias-label-secondary:#9fb6c9;
  --dsw-alias-label-tertiary:#6f8aa0;
  --dsw-alias-label-quaternary:#526a80;
  --dsw-alias-label-caption:#6f8aa0;
  --dsw-alias-brand-primary:#5ee7ff;
  --dsw-alias-brand-primary-new-colorprimary-new-color:#5ee7ff;
  --dsw-alias-state-business-primary:#5ee7ff;
  --dsw-alias-state-error-primary:#ff4d6d;
  --dsw-alias-state-success-primary:#3ddc97;
  --dsw-alias-state-warning-primary:#ffb454;
  --dsw-alias-state-warn-primary:#ffb454;
  --dsw-alias-state-idle-primary:#526a80;
  --dsw-specific-bubble:#0e1929;
  --dsw-specific-bubble-highlight:#122033;
  --dsw-specific-input-major:#0b1423;
  --dsw-alias-markdown-code-block:#05080e;
  --dsw-alias-markdown-code-block-banner:#0a1220;
  --dsw-alias-markdown-inline-code:#0e1929;
  --dsw-alias-markdown-tag:#101c2d;
  --dsw-alias-markdown-placeholder:#0a1220;
  --dsw-alias-scrollbar-bg-l1:#142638;
  --dsw-alias-scrollbar-bg-l2:#1a2b41;
  --dsw-alias-scrollbar-hover-l1:#24425f;
  --dsw-alias-scrollbar-hover-l2:#2f5373;
  --dsw-alias-interactive-bg-hover:#ffffff0d;
  --dsw-alias-interactive-bg-active:#ffffff14;
  --dsw-alias-interactive-bg-hover-solid:#122033;
  color-scheme:dark;
  background:#05080e;
  color:var(--dsw-alias-label-primary);
}

/* ── 面板头 ── */
.dshSplitWs_head{
  position:relative;
  z-index:2;
  align-items:center;
  padding:12px 22px 11px;
  background:linear-gradient(180deg,rgba(8,14,24,.96),rgba(5,9,16,.90));
  border-bottom:1px solid rgba(94,231,255,.16);
  box-shadow:0 10px 30px rgba(0,0,0,.35);
}
[data-platform=darwin] .dshSplitWs_head{padding-top:calc(10px + var(--dsh-frame-top-clearance,0px))}
.dshSplitWs_head::after{
  content:"";position:absolute;left:0;right:0;bottom:-1px;height:1px;pointer-events:none;
  background:linear-gradient(90deg,transparent,rgba(94,231,255,.6) 22%,rgba(167,139,250,.28) 56%,transparent);
  background-size:220% 100%;
  animation:dshSciHeadSweep 7s linear infinite;
}
.dshSplitWs_title{
  position:relative;margin:0;padding-top:11px;
  font-size:17px;line-height:1.2;font-weight:600;letter-spacing:.06em;color:#eef8ff;
  text-shadow:0 0 18px rgba(94,231,255,.18);
}
.dshSplitWs_title::before{
  content:"PROJECT MAP · NODES";
  position:absolute;left:0;top:0;
  font-family:ui-monospace,"Nimbus Mono PS","Courier New",monospace;
  font-size:8.5px;line-height:1;font-weight:400;letter-spacing:.24em;
  color:#5ee7ff;opacity:.8;white-space:nowrap;
}
.dshSplitWs_headActions{gap:8px}
.dshSplitWs_head .dshSplitWs_iconButton{
  width:28px;height:28px;border:1px solid transparent;border-radius:3px;color:#7c98b3;
}
.dshSplitWs_head .dshSplitWs_iconButton:hover:not(:disabled){
  color:#5ee7ff;border-color:rgba(94,231,255,.28);background:rgba(94,231,255,.05);
  box-shadow:0 0 10px rgba(94,231,255,.08);
}
.dshSplitWs_modes{
  display:inline-flex;align-items:center;gap:2px;padding:2px;
  border:1px solid #1a2b41;border-radius:3px;background:rgba(4,8,14,.5);
}
.dshSplitWs_mode{
  padding:4px 10px;border:0;border-radius:2px;background:transparent;
  color:#7c98b3;font:inherit;font-size:11.5px;line-height:1.4;cursor:pointer;
  transition:color .15s ease,background .15s ease,box-shadow .15s ease;
}
.dshSplitWs_mode:hover{color:#c7e6f8}
.dshSplitWs_mode[aria-pressed=true]{
  background:linear-gradient(180deg,rgba(94,231,255,.18),rgba(94,231,255,.05));
  color:#dff8ff;box-shadow:0 0 14px rgba(94,231,255,.15),inset 0 0 12px rgba(94,231,255,.06);
  text-shadow:0 0 10px rgba(94,231,255,.35);
}
.dshSplitWs_accelerateSwitch{
  gap:7px;padding:2px 4px;color:#7c98b3;font-size:11.5px;transition:color .15s ease;
}
.dshSplitWs_accelerateSwitch:hover:not(:disabled){color:#c7e6f8}
.dshSplitWs_accelerateSwitch:disabled{opacity:.55;cursor:default}
.dshSplitWs_accelerateTrack{
  width:30px;height:17px;border-radius:999px;background:rgba(4,8,14,.7);
  box-shadow:inset 0 0 0 1px #1a2b41,inset 0 1px 3px rgba(0,0,0,.45);
  transition:background .16s ease,box-shadow .16s ease;
}
.dshSplitWs_accelerateTrackOn{
  background:linear-gradient(180deg,rgba(94,231,255,.9),rgba(42,166,205,.85));
  box-shadow:0 0 12px rgba(94,231,255,.3),inset 0 0 0 1px rgba(94,231,255,.5);
}
.dshSplitWs_accelerateThumb{
  left:2px;top:2px;width:13px;height:13px;background:#eef8ff;
  box-shadow:0 1px 3px rgba(0,0,0,.5),0 0 6px rgba(94,231,255,.25);
}
.dshSplitWs_accelerateTrackOn .dshSplitWs_accelerateThumb{transform:translateX(13px)}
.dshSplitWs_accelerateLabel{font-size:11.5px;letter-spacing:.02em}
.dshSplitWs_memoryUsage{font-size:11.5px;color:#5d7d99;letter-spacing:.02em;font-variant-numeric:tabular-nums}
.dshSplitWs_head .dshSplitWs_accelerateSwitch{
  appearance:none;-webkit-appearance:none;border:0;background:transparent;box-shadow:none;
}
.dshSplitWs_head .dshSplitWs_accelerateSwitch:hover:not(:disabled){
  background:transparent;border-color:transparent;
}
.dshSplitWs_headError{
  position:relative;z-index:2;
  background:rgba(255,77,109,.04);
  border-bottom:1px solid rgba(255,77,109,.18);
}

/* ── 棋盘 ── */
.dshSplitWs_board{
  position:relative;
  padding:12px 14px 14px;
  counter-reset:dshSciNode;
  background:
    radial-gradient(ellipse 50% 35% at 14% -6%,rgba(94,231,255,.10),transparent 62%),
    radial-gradient(ellipse 42% 32% at 92% 108%,rgba(167,139,250,.08),transparent 62%),
    radial-gradient(circle,rgba(94,231,255,.18) 1px,transparent 1.15px) 0 0/22px 22px,
    #05080e;
}

/* ── 窗格 ── */
.dshSplitWs_pane{
  position:relative;
  counter-increment:dshSciNode;
  border:1px solid #24425f;
  border-radius:16px;
  background:
    radial-gradient(circle at 50% 0%,rgba(94,231,255,.035),transparent 62%),
    linear-gradient(180deg,rgba(12,22,38,.94),rgba(6,11,20,.97));
  box-shadow:0 12px 30px rgba(0,0,0,.42),inset 0 0 38px rgba(56,140,200,.035);
}

.dshSplitWs_pane[data-drop=true]{
  border-color:#5ee7ff;
  box-shadow:0 0 0 2px rgba(94,231,255,.65),0 0 30px rgba(94,231,255,.25);
}
.dshSplitWs_pane::before{
  content:"";position:absolute;inset:0;z-index:6;padding:1px;border-radius:5px;pointer-events:none;
  background:conic-gradient(from var(--dshSciRing,0deg),transparent 0deg 205deg,rgba(94,231,255,.65) 248deg,rgba(94,231,255,.06) 286deg,transparent 326deg 360deg);
  -webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);
  -webkit-mask-composite:xor;
  mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);
  mask-composite:exclude;
  animation:dshSciRingSpin 7s linear infinite;
  opacity:.9;
}

@property --dshSciRing{syntax:"<angle>";initial-value:0deg;inherits:false}
@keyframes dshSciRingSpin{to{--dshSciRing:360deg}}


/* ── 窗格标题栏 ── */
.dshSplitWs_paneHead{
  position:relative;
  gap:4px;
  padding:18px 5px 6px 10px;
  border-bottom:1px solid #1a2b41;
  background:linear-gradient(180deg,rgba(12,21,35,.92),rgba(8,14,24,.75));
  color:#dceaf7;
  cursor:grab;
}
.dshSplitWs_paneHead::before{
  content:"●  NODE " counter(dshSciNode,decimal-leading-zero);
  position:absolute;left:10px;top:4px;
  font-family:ui-monospace,"Nimbus Mono PS","Courier New",monospace;
  font-size:8px;line-height:1.4;letter-spacing:.18em;
  color:#5ee7ff;opacity:.8;pointer-events:none;white-space:nowrap;
}
.dshSplitWs_paneHead::after{
  content:"";position:absolute;left:0;right:0;top:0;height:1px;pointer-events:none;
  background:linear-gradient(90deg,transparent,rgba(94,231,255,.45),transparent);
  opacity:.55;
}
.dshSplitWs_pane[data-active=true] .dshSplitWs_paneHead{
  border-bottom-color:transparent;
  background:linear-gradient(180deg,rgba(26,20,18,.94),rgba(12,12,16,.82));
  color:#eef8ff;
}
.dshSplitWs_pane[data-active=true] .dshSplitWs_paneHead::before{
  content:"●  NODE " counter(dshSciNode,decimal-leading-zero) "  /  ACTIVE";
  color:#ffb066;opacity:.9;
}
.dshSplitWs_pane[data-active=true] .dshSplitWs_paneHead::after{
  background:linear-gradient(90deg,transparent,rgba(255,122,26,.7),transparent);
  opacity:.9;
}
.dshSplitWs_wsName{font-size:13.5px;line-height:1.4;font-weight:600;letter-spacing:.01em;color:#e9f4ff}
.dshSplitWs_wsPath{
  font-family:ui-monospace,"Nimbus Mono PS","Courier New",monospace;
  font-size:8.5px;line-height:1.5;color:#7c98b3;
}
.dshSplitWs_pane[data-active=true] .dshSplitWs_wsName{color:#eef8ff}
.dshSplitWs_pane[data-active=true] .dshSplitWs_wsPath{color:#9fb6c9;opacity:1}
.dshSplitWs_pane .dshSplitWs_iconButton{width:24px;height:24px;color:#6d8499;border-radius:3px}
.dshSplitWs_pane .dshSplitWs_iconButton:hover:not(:disabled){
  color:#5ee7ff;background:rgba(94,231,255,.06);box-shadow:0 0 10px rgba(94,231,255,.08);
}
.dshSplitWs_pane[data-active=true] .dshSplitWs_iconButton{color:#8fa8bd;opacity:1}
.dshSplitWs_pane[data-active=true] .dshSplitWs_iconButton:hover:not(:disabled){
  color:#ffb066;background:rgba(255,122,26,.08);opacity:1;
}
.dshSplitWs_pane[data-active=true] .dshSplitWs_iconButtonOpen{
  background:rgba(255,122,26,.1);color:#ffb066;opacity:1;
}
.dshSplitWs_trigger{height:22px;padding:0 5px;border:1px solid transparent;border-radius:3px;color:#7c98b3;font-size:10.5px}
.dshSplitWs_trigger:hover:not(:disabled){color:#5ee7ff;background:rgba(94,231,255,.05)}
.dshSplitWs_triggerOpen{border-color:#24425f;background:rgba(10,18,30,.8);color:#dceaf7}
.dshSplitWs_pane[data-active=true] .dshSplitWs_trigger{color:#8fa8bd;opacity:1}
.dshSplitWs_pane[data-active=true] .dshSplitWs_trigger:hover:not(:disabled){
  color:#ffb066;background:rgba(255,122,26,.06);
}
.dshSplitWs_pane[data-active=true] .dshSplitWs_triggerOpen{
  background:rgba(255,122,26,.08);border-color:rgba(255,122,26,.25);color:#ffb066;
}

/* ── 会话视图标签 ── */
.dshSplitWs_paneViewTabs{
  background:rgba(8,14,24,.5);
  border-bottom:1px solid #1a2b41;
  padding:0 14px;gap:16px;
}
.dshSplitWs_paneViewTab{
  padding:5px 0 7px;font-size:11.5px;letter-spacing:.06em;color:#6d8499;
}
.dshSplitWs_paneViewTab:hover{color:#c7e6f8}
.dshSplitWs_paneViewTabActive{color:#5ee7ff}
.dshSplitWs_paneViewTabActive::after{background:#5ee7ff;box-shadow:0 0 8px rgba(94,231,255,.6)}
.dshSplitWs_pane[data-active=true] .dshSplitWs_paneViewTabActive{color:#ffb066}
.dshSplitWs_pane[data-active=true] .dshSplitWs_paneViewTabActive::after{
  background:#ff7a1a;box-shadow:0 0 8px rgba(255,122,26,.6);
}

/* ── 内容区 ── */
/*
 * 内容区背景：每个窗格按自己的 --dshSplitWs-pane-tint 做一层「半透明彩色玻璃」。
 *
 * 不是把整块底色染成一个实心色，而是：
 *   1. 左上角一团柔光（径向渐变，最高 20% 色相），向右下淡出；
 *   2. 顶部一条很薄的色雾（线性渐变，8% → 透明），把标题栏与内容区接起来；
 *   3. 最底层仍是原来的深色 #05080e。
 * 色相只出现在这三层半透明渐变里，所以靠近底部的正文区几乎回到原深色，
 * 待久了不会觉得在看一块彩色纸。
 *
 * 会话根与气泡的背景 token 也改成半透明深色（rgba），让渐变透上来：
 *   - bg-base 只留 48% 深色遮罩，是「玻璃」的厚度；
 *   - 气泡 / 输入框 / 代码块保持接近原色的深色，只掺 6%~8% 色相，
 *     避免整段对话连同气泡一起变成色块（这是第一版最难看的地方）。
 *
 * 文字 token 基本不动：正文 #dceaf7、次要 #9fb6c9 在每一层上对比度都 > 7:1；
 * 只有三级文字（时间戳、状态、路径）从 #6f8aa0 提亮到 #839db2 —— 原色在
 * 左上角最亮的 20% 光晕上只有约 3.9:1，提亮后最差也有 4.6:1。
 */
.dshSplitWs_paneBody{
  color-scheme:dark;
  background:
    radial-gradient(125% 78% at 0% 0%,
      color-mix(in srgb,var(--dshSplitWs-pane-tint,#5ee7ff) 20%,transparent) 0%,
      color-mix(in srgb,var(--dshSplitWs-pane-tint,#5ee7ff) 7%,transparent) 36%,
      transparent 68%),
    linear-gradient(180deg,
      color-mix(in srgb,var(--dshSplitWs-pane-tint,#5ee7ff) 8%,transparent) 0%,
      transparent 44%),
    #05080e;
  --dsw-alias-bg-base:color-mix(in srgb,var(--dshSplitWs-pane-tint,#5ee7ff) 5%,rgba(5,8,14,.44));
  --dsw-alias-bg-layer-1:color-mix(in srgb,var(--dshSplitWs-pane-tint,#5ee7ff) 8%,rgba(10,18,32,.68));
  --dsw-alias-bg-layer-2:color-mix(in srgb,var(--dshSplitWs-pane-tint,#5ee7ff) 10%,rgba(14,25,41,.8));
  --dsw-specific-bubble:color-mix(in srgb,var(--dshSplitWs-pane-tint,#5ee7ff) 5%,rgba(14,25,41,.9));
  --dsw-specific-input-major:color-mix(in srgb,var(--dshSplitWs-pane-tint,#5ee7ff) 6%,rgba(11,20,35,.9));
  --dsw-alias-markdown-code-block:rgba(5,8,14,.72);
  --dsw-alias-markdown-code-block-banner:rgba(10,18,32,.78);
  --dsw-alias-markdown-inline-code:rgba(14,25,41,.8);
  --dsw-alias-label-tertiary:#839db2;
  --dsw-alias-label-caption:#839db2;
}
.dshSplitWs_paneViewContent{
  background:transparent;scrollbar-width:thin;
  scrollbar-color:color-mix(in srgb,var(--dshSplitWs-pane-tint,#5ee7ff) 26%,transparent) transparent;
}
.dshSplitWs_paneViewContent *{
  scrollbar-width:thin;
  scrollbar-color:color-mix(in srgb,var(--dshSplitWs-pane-tint,#5ee7ff) 26%,transparent) transparent;
}
.dshSplitWs_paneBody ::-webkit-scrollbar{width:8px;height:8px}
.dshSplitWs_paneBody ::-webkit-scrollbar-thumb{
  border-radius:8px;
  background:color-mix(in srgb,var(--dshSplitWs-pane-tint,#5ee7ff) 24%,transparent);
}
.dshSplitWs_paneBody ::-webkit-scrollbar-track{background:transparent}
.dshSplitWs_paneError{
  background:rgba(255,77,109,.05);border-bottom:1px solid rgba(255,77,109,.22);color:#ff8ba0;
}
.dshSplitWs_paneEmpty{color:#7c98b3}

/* ── 正文逐行浮现（主界面与平铺面板的助手正文） ── */
/*
 * 让助手正文按「段落 / 列表项 / 标题 / 引用 / 代码块 / 表格」逐块淡入上浮，
 * 每块 2 秒。相比原来整条消息一起出现，视觉上就是一行接一行浮现：
 *   - Markdown 的每个 <p>、<li>、<h*> 是独立块，各自有自己的动画；
 *   - 同一段落内部的自动换行仍是一个块（浏览器排版结果，CSS 无法拆成视觉行）；
 *   - 用户消息（user）、工具调用（tool-call）、思考过程（reasoning）不命中；
 *   - 行内节点（strong/em/code/span）不单独动画，避免逐字抖动。
 *
 * 流式输出时新段落是新建节点，播放一次；已有段落由 React 复用，不会每来
 * 一个 token 重播。用 both 让每块在动画开始前保持透明。
 *
 * 第一条选择器覆盖主界面会话（以及平铺面板里的会话，它们同样带
 * [data-conversation-content]）；第二条保留给没有这个属性的旧会话根。
 */
@keyframes dshSplitWsTextRise{
  from{opacity:0;transform:translateY(6px)}
  to{opacity:1;transform:translateY(0)}
}
[data-conversation-content] [data-chat-flow-key][data-chat-flow-kind="assistant-step"]:not([data-chat-group-part="reasoning"]) :is(p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,table),
.dshSplitWs_paneBody [data-chat-flow-key][data-chat-flow-kind="assistant-step"]:not([data-chat-group-part="reasoning"]) :is(p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,table){
  animation:dshSplitWsTextRise 2s cubic-bezier(.2,.8,.2,1) both;
}
@media (prefers-reduced-motion:reduce){
  [data-conversation-content] [data-chat-flow-key][data-chat-flow-kind="assistant-step"]:not([data-chat-group-part="reasoning"]) :is(p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,table),
  .dshSplitWs_paneBody [data-chat-flow-key][data-chat-flow-kind="assistant-step"]:not([data-chat-group-part="reasoning"]) :is(p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,table){animation:none !important}
}

/* ── 派单流星 ── */
/*
 * 光点是一个 1px 定位容器：offset-path 由 client.fx.js 随机生成，容器沿路径
 * 移动并自动转向。头部 7px 白心；外面一圈 76px 金色柔光；后面两条（粗光带 +
 * 白色亮芯）形成流星尾巴。没有轨迹线。
 */
.dshSplitWs_fxComet{
  position:fixed;left:0;top:0;width:1px;height:1px;
  offset-rotate:auto;pointer-events:none;z-index:2147483000;
  will-change:offset-distance;mix-blend-mode:screen;
}
.dshSplitWs_fxGlow{
  position:absolute;left:0;top:0;width:120px;height:120px;margin:-60px 0 0 -60px;border-radius:50%;
  background:radial-gradient(circle,rgba(255,245,205,.5) 0%,rgba(255,210,122,.25) 40%,rgba(255,190,60,0) 75%);
  filter:blur(8px);pointer-events:none;
}
.dshSplitWs_fxHead{
  position:absolute;left:0;top:0;width:7px;height:7px;margin:-3.5px 0 0 -3.5px;border-radius:50%;
  background:radial-gradient(circle,#fff 0 30%,#fff3c4 48%,#ffd27a 70%,rgba(255,170,40,0) 100%);
  box-shadow:0 0 8px #fff,0 0 22px #ffd27a,0 0 46px rgba(255,190,60,.95);
}
.dshSplitWs_fxTail{
  position:absolute;left:-96px;top:-2px;width:96px;height:4px;border-radius:999px;
  background:linear-gradient(90deg,rgba(255,190,60,0) 0%,rgba(255,210,122,.18) 38%,rgba(255,235,190,.75) 84%,rgba(255,255,255,.95) 100%);
  filter:blur(1px);
}
.dshSplitWs_fxTailCore{
  position:absolute;left:-72px;top:-.75px;width:72px;height:1.5px;border-radius:999px;
  background:linear-gradient(90deg,rgba(255,255,255,0) 0%,rgba(255,250,220,.9) 100%);
  filter:blur(.3px);
}
/*
 * 窗格边框高亮：一个和窗格等大的独立描边框，盖在 body 上。
 * 不走窗格自己的 box-shadow，避免被选中态/overflow 吃掉；颜色由 JS 按源/目标设置。
 */
.dshSplitWs_fxFlash{
  position:fixed;box-sizing:border-box;border:3px solid transparent;border-radius:10px;
  pointer-events:none;z-index:2147483000;mix-blend-mode:screen;
  will-change:opacity,box-shadow;
}
/*
 * 命中白光：盖住整个窗格的半透明白色层，出现很快、消失较慢。
 * 放在边框高亮下面，边框仍然看得见。
 */
.dshSplitWs_fxHit{
  position:fixed;box-sizing:border-box;background:#fff;border-radius:10px;
  pointer-events:none;z-index:2147482999;will-change:opacity;
}

/* ── 分隔条：发光竖线 + 呼吸菱形 ── */
.dshSplitWs_splitter::before{
  content:"";position:absolute;left:50%;top:50%;width:5px;height:5px;
  transform:translate(-50%,-50%) rotate(45deg);
  border:1px solid rgba(94,231,255,.55);background:#05080e;
  box-shadow:0 0 8px rgba(94,231,255,.35);
  animation:dshSciSplit 3.2s ease-in-out infinite;
  pointer-events:none;
}
.dshSplitWs_splitterLine{
  width:1px;height:34px;border-radius:0;
  background:linear-gradient(180deg,transparent,rgba(94,231,255,.28),transparent);
}
.dshSplitWs_splitter[data-dir=col] .dshSplitWs_splitterLine{
  width:34px;height:1px;
  background:linear-gradient(90deg,transparent,rgba(94,231,255,.28),transparent);
}
.dshSplitWs_splitter:hover .dshSplitWs_splitterLine,
.dshSplitWs_splitter:focus-visible .dshSplitWs_splitterLine,
.dshSplitWs_splitterActive .dshSplitWs_splitterLine{
  background:rgba(94,231,255,.6);transform:none;box-shadow:0 0 10px rgba(94,231,255,.35);
}
@keyframes dshSciHeadSweep{from{background-position:120% 0}to{background-position:-120% 0}}
@keyframes dshSciSplit{
  0%,100%{transform:translate(-50%,-50%) rotate(45deg) scale(1);box-shadow:0 0 8px rgba(94,231,255,.3)}
  50%{transform:translate(-50%,-50%) rotate(45deg) scale(1.25);box-shadow:0 0 16px rgba(94,231,255,.6)}
}

@media (max-width:1320px){
  .dshSplitWs_title{font-size:15px}
  .dshSplitWs_wsName{font-size:13px}
  .dshSplitWs_paneHead{padding-top:16px}
}
@media (prefers-reduced-motion:reduce){
  .dshSplitWs_head::after,
  .dshSplitWs_pane::before,
  .dshSplitWs_splitter::before{animation:none !important}
}
`,
      /*
       * 对话区右键菜单：解释所选内容 / 通俗解释。
       * fixed 定位，坐标来自触发时的 clientX/clientY，不会被窗格的 overflow 裁掉。
       */
      '.dshSplitWs_contextMenu{position:fixed;z-index:1000;min-width:150px;padding:4px;border-radius:8px;background-color:#1b2430;border:1px solid var(--dsw-alias-border-l3);box-shadow:var(--dsw-elevation-panel);display:flex;flex-direction:column;gap:2px}',
      '.dshSplitWs_contextMenuItem{display:block;width:100%;padding:6px 10px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font:var(--dsw-font-xs-13);text-align:left;cursor:pointer}',
      '.dshSplitWs_contextMenuItem:hover{background:var(--dsw-alias-bg-layer-2)}',
      '@keyframes dshSplitWsWriteLine{0%{clip-path:inset(0 100% 0 0)}70%{clip-path:inset(0 0 0 0)}100%{clip-path:inset(0 0 0 0)}}',
      '@keyframes dshSplitWsWritePen{0%{transform:translateX(0)}70%{transform:translateX(7px)}100%{transform:translateX(7px)}}',
      '@keyframes dshSplitWsSpin{to{transform:rotate(360deg)}}',
      '@media (prefers-reduced-motion: reduce){.dshSplitWs_turnLayer{display:none}.dshSplitWs_liveBody{animation:none}.dshSplitWs_liveCover[data-anim]{animation:none}}',
      '@keyframes dshSplitWsPageIn{0%{opacity:.45;transform:translateY(3px);filter:brightness(.94)}100%{opacity:1;transform:translateY(0);filter:brightness(1)}}',
      '@keyframes dshSplitWsFly{0%{transform:translate3d(0,0,0) rotate(0deg) scale(1);opacity:1}7%{transform:translate3d(0,-10px,0) rotate(-1.2deg) scale(1.004);opacity:1}100%{transform:translate3d(var(--fly-x,42%),var(--fly-y,78%),0) rotate(var(--fly-rot,16deg)) scale(.88);opacity:0}}',
      '@keyframes dshSplitWsCoverFaceIn{0%{opacity:0}100%{opacity:1}}',
      '@media (prefers-reduced-motion: reduce){.dshSplitWs_turnLayer{display:none}.dshSplitWs_liveBody{animation:none}}',
      '@keyframes dshSplitWsCardIn{from{opacity:0;transform:translateY(6px) scale(.985)}to{opacity:1;transform:translateY(0) scale(1)}}',
      '@keyframes dshSplitWsFadeIn{from{opacity:0;transform:translateY(-3px)}to{opacity:1;transform:translateY(0)}}',
      '@keyframes dshSplitWsDash{to{stroke-dashoffset:-22}}',
      '@keyframes dshSplitWsFlow{from{stroke-dashoffset:0}to{stroke-dashoffset:-100}}',
      '@keyframes dshSplitWsBlink{0%,100%{opacity:.45}50%{opacity:1}}',
      '@keyframes dshSplitWsDropPulse{0%,100%{box-shadow:inset 0 0 30px rgba(94,231,255,.07)}50%{box-shadow:inset 0 0 48px rgba(94,231,255,.16)}}',
      '@keyframes dshSplitWsStaged{0%,100%{box-shadow:0 10px 28px rgba(0,0,0,.38),0 0 18px rgba(167,139,250,.10)}50%{box-shadow:0 10px 28px rgba(0,0,0,.38),0 0 28px rgba(167,139,250,.22)}}',
      '@keyframes dshSplitWsFloat{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px)}}',
      '@keyframes dshSplitWsMasonWallCycle{0%,90.6%{opacity:1;transform:translateY(0)}96.3%,100%{opacity:0;transform:translateY(3px)}}',
      '@keyframes dshSplitWsMasonZzz{0%{opacity:0;transform:translate(0,2px) scale(var(--zzz-scale,1))}10%{opacity:.9}80%{opacity:.5}100%{opacity:0;transform:translate(4px,-6px) scale(var(--zzz-scale,1))}}',
      '@keyframes dshSplitWsMasonSweat{0%{opacity:0;transform:translate(0,0)}10%{opacity:1}70%{opacity:1}100%{opacity:0;transform:translate(var(--sweat-sway,0),4px)}}',
      '@keyframes dshSplitWsMasonSweatWindow{0%,18.9%{opacity:0}20.5%{opacity:1}68.2%{opacity:1}70%,100%{opacity:0}}',
      '@keyframes dshSplitWsMasonBlink{0%,96%{fill:var(--dshSplitWs-mason-base,#0a1220)}97%,99%{fill:currentColor}100%{fill:var(--dshSplitWs-mason-base,#0a1220)}}',
      '@keyframes dshSplitWsMasonPress{0%,17.9%{transform:translateY(0)}18.9%{transform:translateY(1px)}20.9%{transform:translateY(0)}26.4%{transform:translateY(0)}27.4%{transform:translateY(1px)}29.4%{transform:translateY(0)}34.9%{transform:translateY(0)}35.9%{transform:translateY(1px)}37.9%{transform:translateY(0)}43.3%{transform:translateY(0)}44.3%{transform:translateY(1px)}46.3%{transform:translateY(0)}51.8%{transform:translateY(0)}52.8%{transform:translateY(1px)}54.8%{transform:translateY(0)}60.3%{transform:translateY(0)}61.3%{transform:translateY(1px)}63.3%{transform:translateY(0)}68.8%{transform:translateY(0)}69.8%{transform:translateY(1px)}71.8%{transform:translateY(0)}100%{transform:translateY(0)}}',
      '@media (prefers-reduced-motion:reduce){.dshSplitWs_graphWrap *{animation:none !important;transition:none !important}}',
    ].join('');

    /** class 名对照表：组件里统一用这里的名字，避免散落的裸字符串。 */
    const css = {
      root: 'dshSplitWs_root',
      floatingPane: 'dshSplitWs_floatingPane',
      floatingPaneActive: 'dshSplitWs_floatingPaneActive',
      floatingBar: 'dshSplitWs_floatingBar',
      floatingTitle: 'dshSplitWs_floatingTitle',
      floatingClose: 'dshSplitWs_floatingClose',
      floatingBody: 'dshSplitWs_floatingBody',
      floatResize: 'dshSplitWs_floatResize',
      head: 'dshSplitWs_head',
      headMain: 'dshSplitWs_headMain',
      title: 'dshSplitWs_title',
      headActions: 'dshSplitWs_headActions',
      accelerateSwitch: 'dshSplitWs_accelerateSwitch',
      accelerateTrack: 'dshSplitWs_accelerateTrack',
      accelerateTrackOn: 'dshSplitWs_accelerateTrackOn',
      accelerateThumb: 'dshSplitWs_accelerateThumb',
      accelerateLabel: 'dshSplitWs_accelerateLabel',
      memoryUsage: 'dshSplitWs_memoryUsage',
      headError: 'dshSplitWs_headError',
      headErrorText: 'dshSplitWs_headErrorText',
      board: 'dshSplitWs_board',
      boardEmpty: 'dshSplitWs_boardEmpty',
      boardTree: 'dshSplitWs_boardTree',
      split: 'dshSplitWs_split',
      splitRow: 'dshSplitWs_splitRow',
      splitCol: 'dshSplitWs_splitCol',
      splitChild: 'dshSplitWs_splitChild',
      splitter: 'dshSplitWs_splitter',
      splitterLine: 'dshSplitWs_splitterLine',
      splitterActive: 'dshSplitWs_splitterActive',
      pane: 'dshSplitWs_pane',
      paneNotice: 'dshSplitWs_paneNotice',
      newSessionOverlay: 'dshSplitWs_newSessionOverlay',
      newSessionBox: 'dshSplitWs_newSessionBox',
      newSessionTitle: 'dshSplitWs_newSessionTitle',
      newSessionOption: 'dshSplitWs_newSessionOption',
      newSessionOptionLabel: 'dshSplitWs_newSessionOptionLabel',
      newSessionOptionHint: 'dshSplitWs_newSessionOptionHint',
      newSessionCancel: 'dshSplitWs_newSessionCancel',
      paneHead: 'dshSplitWs_paneHead',
      paneHeading: 'dshSplitWs_paneHeading',
      wsName: 'dshSplitWs_wsName',
      wsPath: 'dshSplitWs_wsPath',
      paneBody: 'dshSplitWs_paneBody',
      paneViewShell: 'dshSplitWs_paneViewShell',
      paneViewTabs: 'dshSplitWs_paneViewTabs',
      paneViewTabList: 'dshSplitWs_paneViewTabList',
      turnRailWrap: 'dshSplitWs_turnRailWrap',
      turnRailArrow: 'dshSplitWs_turnRailArrow',
      turnRailCount: 'dshSplitWs_turnRailCount',
      turnRailCountPinned: 'dshSplitWs_turnRailCountPinned',
      turnRail: 'dshSplitWs_turnRail',
      turnRailMark: 'dshSplitWs_turnRailMark',
      turnRailMarkLast: 'dshSplitWs_turnRailMarkLast',
      turnRailMarkSelected: 'dshSplitWs_turnRailMarkSelected',
      turnRailMarkUnloaded: 'dshSplitWs_turnRailMarkUnloaded',
      paneViewTab: 'dshSplitWs_paneViewTab',
      paneViewTabActive: 'dshSplitWs_paneViewTabActive',
      paneViewContent: 'dshSplitWs_paneViewContent',
      contextMenu: 'dshSplitWs_contextMenu',
      contextMenuItem: 'dshSplitWs_contextMenuItem',
      paneEmpty: 'dshSplitWs_paneEmpty',
      paneError: 'dshSplitWs_paneError',
      button: 'dshSplitWs_button',
      saveLayout: 'dshSplitWs_saveLayout',
      saveSpinner: 'dshSplitWs_saveSpinner',
      primary: 'dshSplitWs_primary',
      iconButton: 'dshSplitWs_iconButton',
      iconButtonOpen: 'dshSplitWs_iconButtonOpen',
      popover: 'dshSplitWs_popover',
      trigger: 'dshSplitWs_trigger',
      triggerOpen: 'dshSplitWs_triggerOpen',
      triggerLabel: 'dshSplitWs_triggerLabel',
      sessionLabel: 'dshSplitWs_sessionLabel',
      popoverList: 'dshSplitWs_popoverList',
      menuItem: 'dshSplitWs_menuItem',
      menuItemActive: 'dshSplitWs_menuItemActive',
      menuItemLabel: 'dshSplitWs_menuItemLabel',
      menuItemHint: 'dshSplitWs_menuItemHint',
      menuItemCheck: 'dshSplitWs_menuItemCheck',
      menuRow: 'dshSplitWs_menuRow',
      menuDelete: 'dshSplitWs_menuDelete',
      menuNote: 'dshSplitWs_menuNote',
      skillRow: 'dshSplitWs_skillRow',
      skillRowOn: 'dshSplitWs_skillRowOn',
      skillText: 'dshSplitWs_skillText',
      skillName: 'dshSplitWs_skillName',
      skillDesc: 'dshSplitWs_skillDesc',
      glyph: 'dshSplitWs_glyph',
      modes: 'dshSplitWs_modes',
      mode: 'dshSplitWs_mode',
      graphWrap: 'dshSplitWs_graphWrap',
      graphBar: 'dshSplitWs_graphBar',
      graphActions: 'dshSplitWs_graphActions',
      graphVideoButton: 'dshSplitWs_graphVideoButton',
      graphVideoIcon: 'dshSplitWs_graphVideoIcon',
      graphReject: 'dshSplitWs_graphReject',
      graphDegraded: 'dshSplitWs_graphDegraded',
      graphScroll: 'dshSplitWs_graphScroll',
      graphCanvas: 'dshSplitWs_graphCanvas',
      graphSvg: 'dshSplitWs_graphSvg',
      graphEdge: 'dshSplitWs_graphEdge',
      graphEdgeFlow: 'dshSplitWs_graphEdgeFlow',
      graphEdgePending: 'dshSplitWs_graphEdgePending',
      graphArrow: 'dshSplitWs_graphArrow',
      graphDiagnostic: 'dshSplitWs_graphDiagnostic',
      graphEdgeEdit: 'dshSplitWs_graphEdgeEdit',
      graphEdgeNote: 'dshSplitWs_graphEdgeNote',
      graphEdgeNoteDot: 'dshSplitWs_graphEdgeNoteDot',
      graphEdgeNoteText: 'dshSplitWs_graphEdgeNoteText',
      graphEdgeEditor: 'dshSplitWs_graphEdgeEditor',
      graphEdgeEditorTitle: 'dshSplitWs_graphEdgeEditorTitle',
      graphEdgeEditorHint: 'dshSplitWs_graphEdgeEditorHint',
      graphEdgeEditorInput: 'dshSplitWs_graphEdgeEditorInput',
      graphEdgeEditorActions: 'dshSplitWs_graphEdgeEditorActions',
      graphBody: 'dshSplitWs_graphBody',
      railWrap: 'dshSplitWs_railWrap',
      railResize: 'dshSplitWs_railResize',
      railResizing: 'dshSplitWs_railResizing',
      graphPicker: 'dshSplitWs_graphPicker',
      graphPickerHead: 'dshSplitWs_graphPickerHead',
      graphPickerTitle: 'dshSplitWs_graphPickerTitle',
      graphPickerHeadTop: 'dshSplitWs_graphPickerHeadTop',
      graphPickerCollapse: 'dshSplitWs_graphPickerCollapse',
      graphPickerExpand: 'dshSplitWs_graphPickerExpand',
      graphPickerHint: 'dshSplitWs_graphPickerHint',
      graphPickerScroll: 'dshSplitWs_graphPickerScroll',
      graphPickerEmpty: 'dshSplitWs_graphPickerEmpty',
      graphPickerGroup: 'dshSplitWs_graphPickerGroup',
      graphPickerGroupHead: 'dshSplitWs_graphPickerGroupHead',
      graphPickerGroupToggle: 'dshSplitWs_graphPickerGroupToggle',
      graphPickerGroupActions: 'dshSplitWs_graphPickerGroupActions',
      graphPickerGroupAction: 'dshSplitWs_graphPickerGroupAction',
      graphPickerGroupOpen: 'dshSplitWs_graphPickerGroupOpen',
      graphPickerChevron: 'dshSplitWs_graphPickerChevron',
      graphPickerGroupLabel: 'dshSplitWs_graphPickerGroupLabel',
      graphPickerDot: 'dshSplitWs_graphPickerDot',
      graphPickerItems: 'dshSplitWs_graphPickerItems',
      graphPickerItem: 'dshSplitWs_graphPickerItem',
      graphPickerCardTop: 'dshSplitWs_graphPickerCardTop',
      graphPickerCardWorkspace: 'dshSplitWs_graphPickerCardWorkspace',
      graphPickerCardRun: 'dshSplitWs_graphPickerCardRun',
      graphPickerCardTitle: 'dshSplitWs_graphPickerCardTitle',
      graphPickerCardHint: 'dshSplitWs_graphPickerCardHint',
      graphPickerCardHintText: 'dshSplitWs_graphPickerCardHintText',
      graphPickerCardArrow: 'dshSplitWs_graphPickerCardArrow',
      graphCard: 'dshSplitWs_graphCard',
      graphCardBody: 'dshSplitWs_graphCardBody',
      graphCardAgent: 'dshSplitWs_graphCardAgent',
      graphTalk: 'dshSplitWs_graphTalk',
      graphTalkOn: 'dshSplitWs_graphTalkOn',
      graphPreview: 'dshSplitWs_graphPreview',
      graphPreviewTitle: 'dshSplitWs_graphPreviewTitle',
      graphPreviewRow: 'dshSplitWs_graphPreviewRow',
      graphPreviewLabel: 'dshSplitWs_graphPreviewLabel',
      graphPreviewText: 'dshSplitWs_graphPreviewText',
      graphPreviewEmpty: 'dshSplitWs_graphPreviewEmpty',
      mason: 'dshSplitWs_mason',
      masonBack: 'dshSplitWs_masonBack',
      masonBody: 'dshSplitWs_masonBody',
      masonEye: 'dshSplitWs_masonEye',
      masonWall: 'dshSplitWs_masonWall',
      masonBrickBase: 'dshSplitWs_masonBrickBase',
      masonBrickShadow: 'dshSplitWs_masonBrickShadow',
      masonBrick: 'dshSplitWs_masonBrick',
      masonBrickTop: 'dshSplitWs_masonBrickTop',
      masonBrickFace: 'dshSplitWs_masonBrickFace',
      masonSweatLayer: 'dshSplitWs_masonSweatLayer',
      masonZzz: 'dshSplitWs_masonZzz',
      masonSweat: 'dshSplitWs_masonSweat',
      graphCardWorkspace: 'dshSplitWs_graphCardWorkspace',
      graphCardTitle: 'dshSplitWs_graphCardTitle',
      graphCardMeta: 'dshSplitWs_graphCardMeta',
      graphCardRunning: 'dshSplitWs_graphCardRunning',
      graphCardStaged: 'dshSplitWs_graphCardStaged',
      graphCardState: 'dshSplitWs_graphCardState',
      graphPickerCardState: 'dshSplitWs_graphPickerCardState',
      graphPickerDelete: 'dshSplitWs_graphPickerDelete',
      graphPickerCardTopWithDelete: 'dshSplitWs_graphPickerCardTopWithDelete',
      graphCardActions: 'dshSplitWs_graphCardActions',
      graphCardRename: 'dshSplitWs_graphCardRename',
      graphCardWorkNote: 'dshSplitWs_graphCardWorkNote',
      graphPickerActions: 'dshSplitWs_graphPickerActions',
      graphPickerRename: 'dshSplitWs_graphPickerRename',
      graphRenameBackdrop: 'dshSplitWs_graphRenameBackdrop',
      graphRenamePanel: 'dshSplitWs_graphRenamePanel',
      graphWorkNotePanel: 'dshSplitWs_graphWorkNotePanel',
      graphWorkNoteInput: 'dshSplitWs_graphWorkNoteInput',
      graphWorkNoteCount: 'dshSplitWs_graphWorkNoteCount',
      graphRenameTitle: 'dshSplitWs_graphRenameTitle',
      graphRenameHint: 'dshSplitWs_graphRenameHint',
      graphRenameInput: 'dshSplitWs_graphRenameInput',
      graphRenameError: 'dshSplitWs_graphRenameError',
      graphRenameActions: 'dshSplitWs_graphRenameActions',
      graphCardRemove: 'dshSplitWs_graphCardRemove',
      graphCardDelete: 'dshSplitWs_graphCardDelete',
      graphPort: 'dshSplitWs_graphPort',
      graphEmpty: 'dshSplitWs_graphEmpty',
      goalChildren: 'dshSplitWs_goalChildren',
      goalConfirm: 'dshSplitWs_goalConfirm',
      goalConfirmActions: 'dshSplitWs_goalConfirmActions',
      goalConfirmNo: 'dshSplitWs_goalConfirmNo',
      goalPhaseCard: 'dshSplitWs_goalPhaseCard',
      goalPhaseCardOpen: 'dshSplitWs_goalPhaseCardOpen',
      goalPhaseTitle: 'dshSplitWs_goalPhaseTitle',
      goalOwnerRow: 'dshSplitWs_goalOwnerRow',
      goalOwnerLabel: 'dshSplitWs_goalOwnerLabel',
      goalOwnerSelect: 'dshSplitWs_goalOwnerSelect',
      goalOwnerOptions: 'dshSplitWs_goalOwnerOptions',
      goalOwnerOption: 'dshSplitWs_goalOwnerOption',
      goalOwnerOptionLabel: 'dshSplitWs_goalOwnerOptionLabel',
      goalOwnerEmpty: 'dshSplitWs_goalOwnerEmpty',
      goalOwnerName: 'dshSplitWs_goalOwnerName',
      goalOwnerEdit: 'dshSplitWs_goalOwnerEdit',
      goalOwnerEditActive: 'dshSplitWs_goalOwnerEditActive',
      goalAcceptBlock: 'dshSplitWs_goalAcceptBlock',
      goalAcceptRow: 'dshSplitWs_goalAcceptRow',
      goalAcceptOwnerRow: 'dshSplitWs_goalAcceptOwnerRow',
      goalAcceptLabel: 'dshSplitWs_goalAcceptLabel',
      goalAcceptText: 'dshSplitWs_goalAcceptText',
      meetingPanel: 'dshSplitWs_meetingPanel',
      meetingNav: 'dshSplitWs_meetingNav',
      meetingBack: 'dshSplitWs_meetingBack',
      meetingRows: 'dshSplitWs_meetingRows',
      meetingRow: 'dshSplitWs_meetingRow',
      meetingSpeaking: 'dshSplitWs_meetingSpeaking',
      meetingSpeakingDot: 'dshSplitWs_meetingSpeakingDot',
      meetingRowDot: 'dshSplitWs_meetingRowDot',
      meetingRowOpen: 'dshSplitWs_meetingRowOpen',
      meetingRowForget: 'dshSplitWs_meetingRowForget',
      meetingRowTopic: 'dshSplitWs_meetingRowTopic',
      meetingRowSub: 'dshSplitWs_meetingRowSub',
      meetingHead: 'dshSplitWs_meetingHead',
      meetingTitle: 'dshSplitWs_meetingTitle',
      meetingWsSelect: 'dshSplitWs_meetingWsSelect',
      meetingLabel: 'dshSplitWs_meetingLabel',
      meetingTopicInput: 'dshSplitWs_meetingTopicInput',
      meetingPicks: 'dshSplitWs_meetingPicks',
      meetingPicksHead: 'dshSplitWs_meetingPicksHead',
      meetingCount: 'dshSplitWs_meetingCount',
      meetingPick: 'dshSplitWs_meetingPick',
      meetingPickBlocked: 'dshSplitWs_meetingPickBlocked',
      meetingPickName: 'dshSplitWs_meetingPickName',
      meetingPickFlag: 'dshSplitWs_meetingPickFlag',
      meetingPrimary: 'dshSplitWs_meetingPrimary',
      meetingSecondary: 'dshSplitWs_meetingSecondary',
      meetingDanger: 'dshSplitWs_meetingDanger',
      meetingMeta: 'dshSplitWs_meetingMeta',
      meetingStatus: 'dshSplitWs_meetingStatus',
      meetingRound: 'dshSplitWs_meetingRound',
      meetingError: 'dshSplitWs_meetingError',
      meetingNote: 'dshSplitWs_meetingNote',
      meetingTurns: 'dshSplitWs_meetingTurns',
      meetingTurn: 'dshSplitWs_meetingTurn',
      meetingTurnWho: 'dshSplitWs_meetingTurnWho',
      meetingTurnName: 'dshSplitWs_meetingTurnName',
      meetingTurnFlag: 'dshSplitWs_meetingTurnFlag',
      meetingTurnText: 'dshSplitWs_meetingTurnText',
      meetingSummary: 'dshSplitWs_meetingSummary',
      meetingSummaryLabel: 'dshSplitWs_meetingSummaryLabel',
      meetingSummaryText: 'dshSplitWs_meetingSummaryText',
      meetingActions: 'dshSplitWs_meetingActions',
      meetingSay: 'dshSplitWs_meetingSay',
      meetingSayInput: 'dshSplitWs_meetingSayInput',
      meetingAuto: 'dshSplitWs_meetingAuto',
      meetingAutoLabel: 'dshSplitWs_meetingAutoLabel',
      meetingAutoHint: 'dshSplitWs_meetingAutoHint',
      meetingEmpty: 'dshSplitWs_meetingEmpty',
      goalEditorMask: 'dshSplitWs_goalEditorMask',
      goalEditor: 'dshSplitWs_goalEditor',
      goalEditorTitle: 'dshSplitWs_goalEditorTitle',
      goalEditorInput: 'dshSplitWs_goalEditorInput',
      goalEditorBody: 'dshSplitWs_goalEditorBody',
      goalEditorPreview: 'dshSplitWs_goalEditorPreview',
      goalEditorActions: 'dshSplitWs_goalEditorActions',
      goalEditorHint: 'dshSplitWs_goalEditorHint',
      goalEditorCancel: 'dshSplitWs_goalEditorCancel',
      goalEditorSave: 'dshSplitWs_goalEditorSave',
      goalOneLine: 'dshSplitWs_goalOneLine',
      goalConfirmText: 'dshSplitWs_goalConfirmText',
      goalConfirmYes: 'dshSplitWs_goalConfirmYes',
      goalDelete: 'dshSplitWs_goalDelete',
      goalEmpty: 'dshSplitWs_goalEmpty',
      goalError: 'dshSplitWs_goalError',
      goalHead: 'dshSplitWs_goalHead',
      goalLeaf: 'dshSplitWs_goalLeaf',
      goalLeafDone: 'dshSplitWs_goalLeafDone',
      goalLeafDot: 'dshSplitWs_goalLeafDot',
      goalLeafText: 'dshSplitWs_goalLeafText',
      goalSeq: 'dshSplitWs_goalSeq',
      goalStatus: 'dshSplitWs_goalStatus',
      goalPhaseStatus: 'dshSplitWs_goalPhaseStatus',
      goalNode: 'dshSplitWs_goalNode',
      goalPlaceholder: 'dshSplitWs_goalPlaceholder',
      goalTitle: 'dshSplitWs_goalTitle',
      goalWsSelect: 'dshSplitWs_goalWsSelect',
      goalTotal: 'dshSplitWs_goalTotal',
      goalTotalLabel: 'dshSplitWs_goalTotalLabel',
      goalSortBar: 'dshSplitWs_goalSortBar',
      goalSort: 'dshSplitWs_goalSort',
      goalAddInline: 'dshSplitWs_goalAddInline',
      goalCardHead: 'dshSplitWs_goalCardHead',
      goalPhaseHead: 'dshSplitWs_goalPhaseHead',
      goalPhaseCounts: 'dshSplitWs_goalPhaseCounts',
      goalPhaseSpacer: 'dshSplitWs_goalPhaseSpacer',
      goalCountItem: 'dshSplitWs_goalCountItem',
      goalCountDot: 'dshSplitWs_goalCountDot',
      goalCountNumber: 'dshSplitWs_goalCountNumber',
      goalActionSlot: 'dshSplitWs_goalActionSlot',
      goalCardLabel: 'dshSplitWs_goalCardLabel',
      goalPhaseLabel: 'dshSplitWs_goalPhaseLabel',
      goalAddWarm: 'dshSplitWs_goalAddWarm',
      goalTotalText: 'dshSplitWs_goalTotalText',
      goalTree: 'dshSplitWs_goalTree',
      goalTreeEmpty: 'dshSplitWs_goalTreeEmpty',
      goalTwisty: 'dshSplitWs_goalTwisty',
      goalWall: 'dshSplitWs_goalWall',

    };

    /** 把若干 class 名拼成一个字符串，自动丢掉空值。 */
    function cx(...values) {
      return values.filter(Boolean).join(' ');
    }

    return { CSS, css, cx };
  },
});
