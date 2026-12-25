/**
 * `remote.paneDispatch` 的远端描述符：手写 bundle 里唯一描述「宿主暴露了哪些方法」
 * 的地方。
 *
 * 为什么单独一块：
 *   - 它是纯声明，改一次方法清单才动它；同步器、便签、布局读写的执行逻辑天天改；
 *   - 网关按描述符校验参数，多一个或少一个会直接报 `unexpected "request"`，
 *     这类错误应当在 review 时一眼看到，而不是混在 800 行同步逻辑里；
 *   - 入口挂载命名空间只需要这一份清单，不需要把整个 dispatch 块拉进来。
 *
 * 两条客户端规则（照抄既有实现，别改）：
 *   - `ctx.remote.$mount` 要求每个输入 codec 都是 `strict`；
 *   - 客户端 Typert 注册表又要求 strict codec 同时暴露 `create()` schema 工厂，
 *     所以输入带一个「原样通过」的工厂。它不会被用来校验参数：参数原样送到宿主，
 *     由宿主方法自己检查输入。
 *
 * 加载方式：入口 `client.js` 通过 `require.async('./client.dispatch.remote.js')` 取得本块。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-split-workspaces/client.dispatch.remote.js',
  factory() {
      const DISPATCH_REMOTE_KEY = 'remote.paneDispatch';

      /** 包身份，用于构造远端描述符的 id。 */
      const PLUGIN_ID = '@local/dsh-split-workspaces';

      /** 服务键，与 Host 半边的 `SERVICE_KEY` 必须逐字相同。 */
      const SERVICE_KEY = 'paneDispatch';

      /**
       * 造一条方法描述符。
       * @param method - 宿主服务上的方法名。
       * @param typeSymbol - 该输入类型的标识串（只用于标识，不做校验）。
       * @returns 一条远端描述符。
       */
      function descriptorFor(method, typeSymbol) {
        return {
          id: PLUGIN_ID + '#' + SERVICE_KEY + '/' + method,
          service: SERVICE_KEY,
          namespace: SERVICE_KEY,
          method,
          invocation: { kind: 'direct' },
          parameters: [{
            name: 'request',
            wire: 'request',
            source: 'json',
            codec: {
              mode: 'strict',
              typeSymbol: PLUGIN_ID + '#' + typeSymbol,
              create: () => ({ parse: (value) => value }),
            },
          }],
          result: { mode: 'src-json' },
        };
      }

      /** 本包暴露的方法：绑定 list/set/pullVisual、卡片状态 readStates、目标记录，以及布局 read/write。 */
      const REMOTE_DESCRIPTORS = [
        descriptorFor('list', 'PaneDispatchListRequest'),
        descriptorFor('set', 'PaneDispatchSetRequest'),
        descriptorFor('pullVisual', 'PaneDispatchVisualRequest'),
        descriptorFor('readStates', 'PaneDispatchStatesRequest'),
        descriptorFor('listTargets', 'PaneTargetsListRequest'),
        descriptorFor('addTarget', 'PaneTargetAddRequest'),
        descriptorFor('removeTarget', 'PaneTargetRemoveRequest'),
        descriptorFor('readWorkNotes', 'PaneWorkNotesReadRequest'),
        descriptorFor('setWorkNote', 'PaneWorkNoteSetRequest'),
        descriptorFor('removeWorkNote', 'PaneWorkNoteRemoveRequest'),
        descriptorNoArgs('readGoalWall'),
        descriptorFor('writeGoalWall', 'PaneGoalsWriteRequest'),
        descriptorFor('addGoalPhase', 'PaneGoalPhaseAddRequest'),
        descriptorFor('addGoalTask', 'PaneGoalTaskAddRequest'),
        descriptorFor('listMeetings', 'PaneMeetingListRequest'),
        descriptorFor('readMeeting', 'PaneMeetingReadRequest'),
        descriptorFor('checkMeetingParticipants', 'PaneMeetingCheckRequest'),
        descriptorFor('startMeeting', 'PaneMeetingStartRequest'),
        descriptorFor('continueMeeting', 'PaneMeetingContinueRequest'),
        descriptorFor('sayMeeting', 'PaneMeetingSayRequest'),
        descriptorFor('setAutoContinue', 'PaneMeetingAutoRequest'),
        descriptorFor('finishMeeting', 'PaneMeetingFinishRequest'),
        descriptorFor('cancelMeeting', 'PaneMeetingCancelRequest'),
        descriptorFor('forgetMeeting', 'PaneMeetingForgetRequest'),
        descriptorNoArgs('listNotes'),
        descriptorFor('addNote', 'PaneNoteAddRequest'),
        descriptorFor('updateNote', 'PaneNoteUpdateRequest'),
        descriptorFor('removeNote', 'PaneNoteRemoveRequest'),
        descriptorFor('readActivity', 'PaneActivityReadRequest'),
        descriptorFor('readLayout', 'PaneLayoutReadRequest'),
        descriptorFor('writeLayout', 'PaneLayoutWriteRequest'),
        descriptorNoArgs('readAccelerate'),
        descriptorFor('writeAccelerate', 'PaneAccelerateWriteRequest'),
        descriptorNoArgs('readTalkers'),
        descriptorFor('setTalker', 'PaneTalkerSetRequest'),
        descriptorFor('readLatestTurn', 'PaneLatestTurnRequest'),
      ];

      /**
       * 造一条**无参数**方法描述符。
       *
       * 网关按描述符校验 `args`：Host 方法 `listNotes()` 没有形参，描述符就必须声明
       * 零参数；照抄「一个 request」会让每次调用都报
       * `unexpected "request"`。
       *
       * @param method - 宿主服务上的方法名。
       * @returns 一条远端描述符。
       */
      function descriptorNoArgs(method) {
        return {
          id: PLUGIN_ID + '#' + SERVICE_KEY + '/' + method,
          service: SERVICE_KEY,
          namespace: SERVICE_KEY,
          method,
          invocation: { kind: 'direct' },
          parameters: [],
          result: { mode: 'src-json' },
        };
      }

    return { DISPATCH_REMOTE_KEY, REMOTE_DESCRIPTORS };
  },
});
