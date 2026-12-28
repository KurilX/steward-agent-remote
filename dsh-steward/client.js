/**
 * dsh-steward / client.js —— 浏览器半（总管家面板）
 *
 * 结构：
 *   1. 侧栏图标入口（sidebar.panellist）→ 打开主面板
 *   2. 主面板（main，key = 'steward'）：常用会话总览（主会话 → agent 子会话树）+ 详情/写操作
 *   3. 会话头部按钮（conversation.session.header.actions）：加星 / 设为总管家
 *
 * 数据面：优先走 Typert Remote `steward/call({op, body})`。手机 Liveshare viewer
 * 拿不到 owner-only 的 /api/steward 路由，只能用 Remote；桌面端 owner 也能用同一条 Remote。
 * 没有 connection 服务时退回 POST /api/steward。
 *
 * 0.3.4：面板拆成三个并行标签页（摘要 / 列表 / 对话），各自全宽展示；
 * 不再提供 A/B/C 布局选择。对话页按聊天软件样式：用户消息靠右、管家消息靠左并带头像、
 * 双方不显示昵称；总管家消息做 Markdown 渲染；侧边轮次小方块可点击跳转。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-steward',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'steward';
    const PANEL_ID = 'steward';
    const API = '/api/steward';
    // 0.3：轮询降级时 ≤2s 一次，且走增量游标（cursor + items/removed），不整表替换。
    const REFRESH_MS = 2000;
    const STREAM_RETRY_MS = 3000;
    // 0.3.10：默认最近 30 轮，顶部可继续加载更早上下文；上限只做保护，不再锁死在 20。
    const MAX_TURNS = 500;
    const TURN_STEP = 30;
    const MAX_TTL = 10080;
    const TTL_PRESETS = [30, 120, 720, 1440, 10080];
    // 与 buildDetail 同一口径（FR-5）：长消息默认折叠阈值；服务端已标 collapsed，这里只做兜底。
    const COLLAPSE_CHARS = 600;
    const COLLAPSE_LINES = 8;
    // 0.3.8：侧栏小红点——按会话记住「上次看过的管家回复签名」。
    const SEEN_REPLIES_KEY = 'dsh-steward.seenReplies.v1';

    function loadSeenReplies() {
      try {
        const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : null;
        if (!storage || typeof storage.getItem !== 'function') return {};
        const raw = storage.getItem(SEEN_REPLIES_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        const out = {};
        for (const [id, sig] of Object.entries(parsed)) {
          if (typeof sig === 'string' && sig !== '') out[id] = sig;
        }
        return out;
      } catch (_err) {
        return {};
      }
    }

    function saveSeenReplies(map) {
      try {
        const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : null;
        if (!storage || typeof storage.setItem !== 'function') return;
        storage.setItem(SEEN_REPLIES_KEY, JSON.stringify(map && typeof map === 'object' ? map : {}));
      } catch (_err) {
        /* 存不下只影响刷新后的红点，不阻断面板 */
      }
    }

    // ───────────────────────────── 文案 ─────────────────────────────

    const zh = {
      orchTitle: "对话优先派发",
      orchHelp: "总管家先接住你的消息。开启后，由它决定是否把执行工作交给助手；关闭不取消已接单的任务。",
      orchOn: "已开启",
      orchSuspended: "已配置开启，但当前无法派发",
      orchOff: "已关闭",
      orchLoading: "正在读取当前配置…",
      orchReadError: "暂时读不到配置或回执，不代表任务失败。可刷新核对，聊天不受影响。",
      orchWriteError: "未收到设置保存回执，不能确认是否生效。请先刷新核对。",
      orchLatest: "最近任务回执 · 系统记录",
      orchRefresh: "刷新状态",
      orchEnable: "开启对话优先派发",
      orchDisable: "关闭新派发",
      orchHistory: "最近任务记录",
      orchNoDetail: "暂无系统回执",
      orchUnsupported: "宿主能力尚未确认，不开放新派发。",
      railList: "会话巡航",
      railListSub: "优先看待你处理，其余会话按进度分组。",
      railSearch: "搜索会话、编号、模型或标签",
      railAll: "全部状态",
      railAction: "待你处理",
      railWorking: "运行与排队",
      railQuiet: "空闲与未启动",
      railUnknown: "状态未同步",
      railByStatus: "按状态",
      railByTag: "按标签",
      railTagTools: "标签管理",
      railNone: "没有符合条件的会话",
      railSeen: "显示 {shown} / {total} 个常用会话",
      railMetadata: "会话资料",
      railSettings: "会话与全局偏好",
      railSettingsSub: "会话操作和全局配置分开，不影响其他设置。",
      railSessionGroup: "当前会话",
      railGlobalGroup: "全局配置",
      railAppearanceGroup: "管家头像",
      railMoreSub: "按本机维护、连接共享和会话管理查找工具。",
      railMaintenance: "维护与诊断",
      railConnections: "连接与共享",
      railSessions: "会话管理",
      railDiagnostics: "诊断日志",
      railCompletionScope: '仅用于完成通知',
      railCompletionDefault: '跟随总管家对话（默认）',
      railCompletionHelp: '选定独立模型后，只使用本轮完成摘录生成总结，写入时间线并通知已绑定的飞书。总管家对话不新增一轮，也不会切换对话模型。',
      railFilterLabel: "会话状态",
      railViewLabel: "列表分组方式",
      panel: '总管家',
      title: '总管家 · 常用会话总览',
      subtitle: '状态 · 详情 · 提纲 · 待拍板',
      refresh: '刷新',
      refreshing: '刷新中…',
      loading: '读取中…',
      empty: '常用名单还是空的。用上面的下拉框加一个会话，或在会话头部点「加星」。',
      noSteward: '还没设总管家。',
      stewardIs: '总管家：',
      suggestions: '建议加入',
      suggestPoolTitle: '助手建议（还没加进名单）',
      accept: '加入',
      dismiss: '忽略',
      addSession: '加入常用',
      add: '加入',
      colSession: '会话',
      colStatus: '状态',
      colModel: '模型',
      colPending: '待处理',
      colOutline: '提纲',
      colTime: '最近活动',
      open: '打开',
      nativeOpen: '在 DSH 打开会话',
      panelChat: '面板对话',
      nativeFallback: '未能在 DSH 打开此会话，已切换为面板对话。',
      nativeArchived: '该会话已在 DSH 中归档。可在面板对话中查看；若要在 DSH 打开，请先在 DSH 取消归档。',
      nativeUnknown: 'DSH 当前看不到此会话或还未准备好，已切换为面板对话。',
      nativeEmpty: 'DSH 中没有可显示的对话历史，已切换为面板对话。',
      nativeOpening: '正在打开 DSH 会话…',
      openUnavailable: '这里没有工作区导航（手机端常见），这个按钮暂时用不了。',
      unwatch: '移出常用',
      pin: '置顶',
      unpin: '取消置顶',
      renamed: '名字已更新',
      detail: '详情',
      back: '← 返回列表',
      close: '关闭',
      retry: '重试',
      turns: '轮次',
      tools: '工具调用',
      showTools: '显示工具调用',
      attention: '待拍板 / 异常',
      noAttention: '没有需要你介入的迹象。',
      answerTitle: '等你回答',
      cardTitle: '等你按一下',
      answerSubmit: '提交答案',
      answerSubmitting: '提交中…',
      answerStale: '这个提问已经不在了（可能已经被回答或这一轮结束了）。',
      answerQueued: '这条提问在排队中，等它真正挂起后再答。',
      answerNoQuestions: '这条待答项没有可回答的问题。',
      cardRun: '按这个',
      cardDetails: '详情',
      cardVerbLabel: '动作名',
      cardRefused: '没有执行。',
      cardRunning: '执行中…',
      cardNoAction: '这张行动卡没有可执行的动作名。',
      customPlaceholder: '自己写一个（选填）',
      answered: '答案已提交',
      cardDone: '已执行',
      scanTitle: '手机扫码进入',
      qrMissing: '这台机器上没有二维码库，直接打开链接即可。',
      outlineTitle: '提纲（自动生成或手动生成、可改、持久化）',
      outlineEmpty: '还没生成过提纲。点「生成提纲」让模型总结一版，改完再保存。',
      outlineDraft: '生成提纲',
      outlineDrafting: '模型总结中…',
      outlineDraftDone: '提纲已由模型生成，改完记得保存。',
      outlineSave: '保存提纲',
      outlineSaving: '保存中…',
      outlineSaved: '提纲已保存',
      outlineDirty: '有还没保存的改动',
      // 0.3.13：子会话完成后自动重生成提纲与汇总（默认开启，可在设置里关）
      autoDigestTitle: '自动生成提纲与汇总',
      autoDigestHint: '此按钮同时控制提纲与汇总。开启后，常用会话及子会话完成时自动整理，短时间内的多次完成会合并。关闭后回退为手动点按钮生成。',
      autoDigestOn: '已开启（自动生成）',
      autoDigestOff: '已关闭（手动生成）',
      autoDigestEnable: '开启自动生成',
      autoDigestDisable: '关闭自动生成',
      autoDigestBusy: '保存中…',
      autoDigestSaved: '自动生成设置已保存',
      autoDigestFail: '保存自动生成设置失败：',
      summaryAutoHint: '由模型读每个常用会话最近几轮对话后生成；只汇总常用名单里的顶层会话。默认每次子会话完成会自动重新生成，也可以在设置里关闭后手动点按钮。',
      summaryGeneratedByAuto: '自动生成',
      summaryGeneratedByManual: '手动生成',
      askTitle: '给这个会话发消息',
      askPlaceholder: '要发过去的话…',
      askSend: '发送',
      askSending: '发送中…',
      askQueue: '排队（等当前回合结束）',
      askSteer: '插话（当前回合内）',
      askQueueHint: '排队：等它当前这一轮做完，再按顺序处理这条。',
      askSteerHint: '插话：试着在当前这一回合里就送进去。',
      askSent: '已发送',
      askSentQueue: '已排队，等这一轮结束后会处理。',
      askSentSteer: '已插话送过去。',
      askFail: '发送失败',
      model: '模型',
      modelSet: '切换模型',
      modelPick: '选择要切换的模型',
      modelSwitching: '切换中…',
      modelSwitched: '模型已切换',
      modelCatalogFail: '模型目录读取失败：',
      modelCatalogEmpty: '没有可切换的模型。',
      confirmTitle: '需要你确认',
      confirm: '确认执行',
      cancel: '取消',
      typeConfirmPrompt: '这一步会真的写下去。确认吗？',
      image: '生成总览图',
      share: '手机链接',
      shareCreate: '生成分享链接',
      shareStop: '停止分享',
      shareList: '现有链接',
      shareNone: '现在没有分享链接。',
      shareStopped: '分享已停止',
      adopt: '设为总管家',
      adoptCancel: '取消总管家',
      adopted: '已设为总管家',
      adoptCleared: '已取消总管家',
      confirmAdopt: '把 {id} 设为总管家？总管家是手机面板的默认入口。',
      confirmAdoptClear: '取消 {id} 的总管家身份？',
      confirmModel: '把 {id} 的模型切换为：',
      modelGlobalWarn: '宿主会同时把这个选择更新为全局默认模型。',
      modelSubagentWarn: '这是子代理会话：只改它自己的模型，不改全局默认。',
      confirmCard: '要执行「{title}」吗？',
      confirmCardHint: '按下确认后会立即执行这个动作。',
      confirmShareStop: '停止这个分享？手机上的对应链接会失效。',
      stopConfirm: '确认停止',
      shareOptionsTitle: '生成手机分享链接',
      shareMode: '手机上的权限',
      shareModeView: '只读（看总览、详情）',
      shareModeWrite: '可写（还能发消息、回答问题）',
      shareModeShortView: '只读',
      shareModeShortWrite: '可写',
      shareTtl: '链接有效期',
      ttl30: '30 分钟',
      ttl120: '2 小时',
      ttl720: '12 小时',
      ttl1440: '24 小时',
      ttl10080: '7 天',
      ttlCustom: '自定义（分钟）',
      shareCustomMinutes: '有效分钟数（1–10080）',
      shareTtlInvalid: '有效期要填 1 到 10080 之间的整数分钟。',
      shareConfirm: '确认生成链接',
      shareCreateFail: '生成分享链接失败：',
      shareCreated: '链接已生成',
      shareLinkLabel: '链接',
      shareCapFail: '手机上的面板可能打不开：',
      shareWarnTitle: '这个分享还没完全就绪：',
      shareShowQr: '显示二维码',
      shareLinkNote: '拿到链接或二维码的人可以按上面的权限操作这个面板，请只发给信任的人。',
      minutesUnit: '分钟',
      status_working: '进行中',
      status_needs: '等你拍板',
      status_queued: '排队中',
      status_idle: '空闲',
      status_cold: '已休眠',
      status_unknown: '待核实',
      snapshotPartial: '已显示常用名单，部分会话状态尚未核实。会自动更新，也可以手动刷新。',
      queue: '队列',
      pressure: '压力',
      notFound: '找不到这个会话',
      loadFail: '读取失败',
      refreshFailKeep: '刷新失败，下面保留的是上次的数据：',
      loadingDetail: '正在读取会话详情…',
      detailLoadFail: '详情读取失败：',
      ok: '完成',
      // 列表 / 树
      pinnedTag: '已置顶',
      pendingQ: '提问 {n}',
      pendingC: '行动卡 {n}',
      queueN: '队列 {n}',
      childrenCount: '子会话 {n}',
      expand: '展开',
      collapse: '收起',
      childMore: '更深层会话未随快照返回。',
      activityLabel: '活动',
      manualAddTitle: '手动添加会话',
      manualPlaceholder: '粘贴会话 ID…',
      rename: '设置别名',
      renameSave: '保存名字',
      aliasPlaceholder: '别名（留空 = 用原会话标题）',
      // 详情 / 轮次
      turnTitle: '第 {n} 轮',
      plainText: '会话内容',
      noTurns: '这个会话还没有可读的轮次。',
      turnsShown: '已显示 {shown} / 共 {total} 轮',
      turnsShownUnknown: '已显示 {shown} 轮',
      truncated: '更早的内容被截断了，只保留了最近的原文。',
      loadMore: '加载更多之前的上下文',
      roleUser: '用户',
      roleAssistant: '助手',
      roleTool: '工具调用',
      hit_tool_error: '工具出错',
      hit_subagent_blocked: '子会话卡住了',
      // 操作回执
      watchAdded: '已加入常用名单',
      dismissed: '已忽略这条建议',
      unwatchDone: '已移出常用名单',
      unpinDone: '已取消置顶',
      pinDone: '已置顶',
      imageFail: '生成总览图失败：',
      answerFail: '提交答案失败：',
      unknown: '未知结果',
      outlineDraftSkipped: '生成期间你又改了文字，没覆盖你的版本。',
      outlineDraftFail: '生成提纲失败：',
      outlineSaveFail: '保存提纲失败：',
      modelFail: '切换模型失败：',
      childNoWatchOps: '这是子会话：由父会话的展开列表带出来，不能单独加入常用名单。',
      childrenLabel: '子会话',
      confirmAdoptShort: '切换总管家？',
      confirmTip: '再点一次确认，不会重复执行。',
      confirmUnwatch: '把这条移出常用名单？',
      confirmWatch: '把这条加入常用名单？',
      shareModeViewHint: '对方只能看总览、详情和提纲。',
      shareModeWriteHint: '对方可以替你回问题、发消息，请只发给你信得过的人。',
      shareNoLink: '服务端没有返回分享链接；请重试或看下面的警告。',
      sideHint: '在左边点一张会话卡片，这里会显示详情、轮次和可做的事。',
      stewardBadge: '当前总管家',
      // 0.3.2 子会话往来卡片
      interactionsTitle: '子会话往来',
      interactionsHint: '总管家给子会话发过去的内容，以及子会话返回了什么。点卡片展开查看。',
      interactionSent: '发过去',
      interactionReply: '子会话返回',
      interactionNoReply: '还没有返回内容',
      interactionCount: '发送 {n} 条',
      interactionReplyHas: '已返回',
      interactionReplyNone: '暂无返回',
      interactionFailed: '发送失败',
      interactionOpen: '打开会话',
      interactionAction_ask: '发消息',
      interactionAction_answer: '代答提问',
      interactionAction_decide: '执行行动卡',
      // 0.3.3 摘要条 / 简洁对话 / 头像
      summaryOutline: '摘要',
      summaryNone: '还没有总管家。',
      summaryWorking: '在跑 {n}',
      summaryPending: '待拍板 {n}',
      summaryTotal: '常用 {n}',
      detailSimple: '简洁',
      detailFull: '详细',
      detailModeHint: '简洁：只看对话与子会话卡片；详细：显示系统注入、工具调用与结束原因。',
      avatarTitle: '总管家头像',
      avatarPlaceholder: '图片地址（http/https），或 8 个字符以内的文字',
      avatarPick: '选图片',
      avatarSave: '保存头像',
      avatarClear: '清除头像',
      avatarSaved: '头像已保存',
      avatarCleared: '头像已清除',
      avatarTooBig: '图片太大了，请换一张约 300KB 以内的图片。',
      avatarFail: '设置头像失败：',
      avatarDefault: '管',
      syncBotAvatar: '同步飞书头像',
      refreshBotAvatar: '刷新飞书头像',
      restoreAvatar: '恢复自定义头像',
      stopBotAvatar: '停止同步',
      followingAvatar: '正在跟随飞书机器人头像，每 30 分钟刷新',
      avatarHint: '头像会显示在总管家卡片、详情标题和顶部摘要条上；只存在本机台账里。',
      avatarBadType: '只支持 PNG、JPEG、WebP、GIF 图片。',
      avatarReadFail: '读取图片失败，请重试或改用图片地址。',
      summaryLabel: '总管家摘要',
      detailMode: '对话显示模式',
      // 0.3.4 三标签页 / 聊天式对话
      tabLabel: '面板标签页',
      tabSummary: '摘要',
      tabList: '列表',
      tabChat: '对话',
      tabMore: '更多',
      tabSettings: '设置',
      tabChatHint: '先在「列表」里点一张会话卡片，这里就会显示对话。',
      settingsHint: '先在「列表」里点一张会话卡片，这里就会显示它的设置。',
      settingsTitle: '会话设置',
      morePageTitle: '更多',
      summaryOutlineTitle: '总管家提纲',
      summaryOutlineEmpty: '总管家还没有提纲。可以在「设置」里生成。',
      // 0.3.11：提纲四节标签
      outlineGoal: '目标',
      outlineDone: '已完成',
      outlineDoing: '正在做',
      outlineBlocked: '阻碍',
      outlineEmptySection: '暂无',
      summaryStatLabel: '会话状态统计',
      // 0.3.7：常用会话汇总（表格：大致情况 / 待拍板 / 待验收，内容由模型生成）
      summaryTableTitle: '常用会话汇总',
      summaryGenerate: '生成汇总',
      summaryRegenerate: '重新生成',
      summaryGenerating: '正在汇总常用会话…',
      summaryHint: '由模型读每个常用会话最近几轮对话后生成；只汇总常用名单里的顶层会话。',
      summaryEmpty: '还没有汇总。点「生成汇总」让模型读一遍常用会话。',
      summaryFailed: '汇总失败：',
      summaryColSituation: '大致情况',
      summaryColDecisions: '待拍板',
      summaryColAcceptance: '待验收',
      summaryColSession: '会话',
      summaryColStatus: '状态',
      summaryColActive: '活跃时间',
      summaryGeneratedAt: '生成于 {t}',
      summaryOpen: '打开会话',
      summaryActiveJust: '刚刚活跃',
      summaryActiveNone: '—',
      unreadNew: '有新消息',
      askEnterHint: 'Enter 发送 · Shift+Enter 换行',
      turnRail: '轮次导航',
      turnJump: '跳到第 {turn} 轮',
      turnUserMark: '用户发言的轮次',
      toBottom: '回到底部',
      mdLink: '链接',
      // 0.3 新增
      sysInject: '系统注入',
      sysInjectLines: '系统注入 · {n} 行',
      autoNotifyTitle: '子会话完成了任务',
      autoNotifyTitlePlural: '{n} 个子会话完成了任务',
      autoNotifyExpand: '展开通知详情',
      autoNotifyCollapse: '收起通知详情',
      expandFull: '展开全文',
      collapseFull: '收起',
      more: '更多',
      less: '收起更多',
      overviewPage: '总览页面',
      overviewLoading: '正在生成总览页面…',
      overviewFail: '打开总览页面失败：',
      exportImage: '导出总览图（PNG/HTML）',
      overviewOpenFile: '打开总览图',
      overviewOpenFolder: '打开所在文件夹',
      overviewOpenFail: '打开总览图失败：',
      overviewNoneYet: '还没有生成过总览图',
      overviewOpened: '已打开',
      overviewLastAt: '最近一次总览图',
      pollingNote: '轮询更新',
      liveNote: '实时连接',
      reconnectNote: '实时连接断开，正在重连…',
      disconnectedNote: '连接断开',
      msgPending: '发送中…',
      msgFailed: '发送失败，点击重试',
      retrySend: '重试',
      answerNotReady: '这个提问还在模型中（open），等它挂起后再答。',
      answerDelegated: '这个子对话由另一个活代理（子代理）托管，人不能代答；请把问题写进子代理的最终结果，或由父会话回答。',
      answerCallerNotLive: '这个会话当前没有活实例，暂时不能代答。',
      answerElsewhere: '已在原生界面回答',
      answerReadOnly: '只读分享连接者不能提交答案。',
      readOnlyBanner: '只读模式：分享连接者只能查看，不能发消息或提交答案。',
      writeBanner: '可写模式：分享连接者可以发消息和回答问题。',
      readOnlyAction: '只读分享里不能执行这个操作。',
      questionOpen: '模型中，等待挂起',
      questionChild: '子对话',
      shareProbeFail: 'liveshare 能力探测：',
      shareRetry: '重试',
      shareDiagCopy: '复制诊断信息',
      shareDiagnostic: '诊断信息',
      shareCopied: '已复制诊断信息',
      shareDiagTitle: '分享失败诊断',
      shareNoServiceHint: '未安装或未启用 liveshare；请到插件页确认已安装并启用。',
      // 提问/代答错误码
      status_delegated: '子代理托管，不能代答',
      status_caller_not_live: '会话不在运行',
      status_bad_answer: '答案与问题对不上',
      status_reply_queued: '回复已排队',
      status_not_ready: '提问尚未挂起',
      status_stale: '提问已失效',
      // 0.4.0 飞书分享
      feishuTitle: '飞书机器人',
      feishuHint: '把总管家面板（提纲、汇总、常用会话、待你拍板）推到飞书，并能在飞书里操作；只有绑定的飞书用户能看和操控。',
      feishuUnavailable: '飞书通道未初始化。',
      feishuNoSdk: '这台机器没有飞书 SDK（@larksuiteoapi/node-sdk），无法建立长连接。',
      feishuAppId: 'App ID',
      feishuAppIdPlaceholder: 'cli_ 开头的 App ID',
      feishuAppSecret: 'App Secret',
      feishuAppSecretPlaceholder: '粘贴 App Secret（不会回显）',
      feishuSecretSaved: '已保存凭据（留空 = 不修改）',
      feishuDomain: '平台',
      feishuDomainFeishu: '飞书（中国版）',
      feishuDomainLark: 'Lark（国际版）',
      feishuSaveConnect: '保存并连接',
      feishuQrTitle: '用飞书扫码创建并绑定机器人',
      feishuQrHint: '打开飞书扫描二维码，按提示确认后会自动创建机器人、保存凭据并绑定你的飞书账号，不用再填 App ID 和 App Secret。',
      feishuQrStart: '生成扫码二维码',
      feishuQrRefresh: '重新生成二维码',
      feishuQrCancel: '取消扫码',
      feishuQrScanHint: '请使用飞书扫描二维码，将自动创建机器人',
      feishuQrWaiting: '等待扫码…',
      feishuQrStarting: '正在向飞书申请二维码…',
      feishuQrSaving: '已扫码，正在保存凭据并连接…',
      feishuQrSuccess: '机器人已创建并连接，你的飞书账号已绑定。',
      feishuQrExpired: '二维码已过期，请重新生成。',
      feishuQrCancelled: '扫码已取消。',
      feishuQrFailed: '扫码创建失败：',
      feishuQrLink: '打不开扫码？点这里在飞书里打开',
      feishuQrManual: '手动填写 App ID / App Secret（高级，用于已有企业自建应用）',
      feishuReconnect: '重新连接',
      feishuDisconnect: '断开连接',
      feishuConnected: '已连接',
      feishuConnecting: '连接中…',
      feishuStopped: '已停止',
      feishuErrorState: '出错',
      feishuUnconfigured: '未配置',
      feishuBindCode: '生成绑定码',
      feishuBindHint: '在飞书里私聊机器人，发送：绑定 <绑定码>。只有完成绑定的人能看面板和操作。',
      feishuBound: '已绑定飞书用户',
      feishuUnbound: '还没有绑定飞书用户',
      feishuUnbind: '解除绑定',
      feishuPush: '推送当前面板到飞书',
      feishuPushDetail: '推送当前会话到飞书',
      feishuSaved: '飞书配置已保存',
      feishuSaveFail: '保存飞书配置失败：',
      feishuPushed: '已推送到飞书',
      feishuPushFail: '推送失败：',
      feishuBindGenerated: '绑定码已生成，10 分钟内有效',
      feishuBindFail: '生成绑定码失败：',
      feishuReset: '清空飞书配置',
      feishuResetHint: '会断开连接并删除 App Secret 与绑定关系。',
      feishuBot: '机器人',
      feishuChannelLink: '生成手机分享链接（Liveshare）',
      feishuChannelBot: '推送到飞书机器人',
      feishuChannelBotHint: '把面板完整内容推到已绑定的飞书聊天；在飞书里可以点按钮或发指令操控。',
      feishuChannelNotBound: '先在「更多」页的飞书区块完成配置与绑定。',
      feishuChannelNotReady: '飞书还没连接好，先在「更多」页保存并连接。',
      feishuChannelLinkHint: '生成一个网页链接或二维码，拿到的人按权限查看。',
      feishuChannel: '分享方式',
      feishuCopiedCode: '复制绑定码',
    };

    const en = {
      orchTitle: "Conversation-first delegation",
      orchHelp: "The steward receives your message first and decides what to delegate. Switching off does not cancel accepted work.",
      orchOn: "Enabled",
      orchSuspended: "Enabled in settings, but dispatch is unavailable",
      orchOff: "Off",
      orchLoading: "Reading configuration…",
      orchReadError: "Configuration or receipts are unavailable. Refresh to check. Chat is still available.",
      orchWriteError: "No configuration receipt. Refresh to check before trying again.",
      orchLatest: "Latest task receipt · system record",
      orchRefresh: "Refresh status",
      orchEnable: "Enable conversation-first delegation",
      orchDisable: "Stop new dispatches",
      orchHistory: "Recent task records",
      orchNoDetail: "No system receipt yet",
      orchUnsupported: "New dispatches are unavailable until host capability is verified.",
      railList: "Session Watch",
      railListSub: "Review items that need you first, then scan the remaining sessions.",
      railSearch: "Search sessions, IDs, models or tags",
      railAll: "All statuses",
      railAction: "Needs you",
      railWorking: "Running and queued",
      railQuiet: "Idle or not started",
      railUnknown: "Status not synced",
      railByStatus: "By status",
      railByTag: "By tag",
      railTagTools: "Manage tags",
      railNone: "No sessions match",
      railSeen: "Showing {shown} / {total} watched sessions",
      railMetadata: "Session information",
      railSettings: "Session and global preferences",
      railSettingsSub: "Session controls are separated from global preferences.",
      railSessionGroup: "Current session",
      railGlobalGroup: "Global preferences",
      railAppearanceGroup: "Steward avatar",
      railMoreSub: "Find tools for local maintenance, connections and session management.",
      railMaintenance: "Maintenance and diagnostics",
      railConnections: "Connections and sharing",
      railSessions: "Manage sessions",
      railDiagnostics: "Diagnostic logs",
      railCompletionScope: 'Completion notifications only',
      railCompletionDefault: 'Use the steward conversation (default)',
      railCompletionHelp: 'A separate model summarizes only the just-completed excerpt, then posts to the timeline and any bound Feishu chat. It neither adds a new turn nor changes the steward’s conversation model.',
      railFilterLabel: "Session status",
      railViewLabel: "Group sessions",
      panel: 'Steward',
      title: 'Steward · watched sessions',
      subtitle: 'state · detail · outline · decisions',
      refresh: 'Refresh',
      refreshing: 'Refreshing…',
      loading: 'Loading…',
      empty: 'The watch list is empty. Add a session above, or star it from the session header.',
      noSteward: 'No steward session yet.',
      stewardIs: 'Steward: ',
      suggestions: 'Suggested',
      suggestPoolTitle: 'Assistant suggestions (not watched yet)',
      accept: 'Add',
      dismiss: 'Dismiss',
      addSession: 'Watch',
      add: 'Add',
      colSession: 'Session',
      colStatus: 'State',
      colModel: 'Model',
      colPending: 'Pending',
      colOutline: 'Outline',
      colTime: 'Updated',
      open: 'Open',
      nativeOpen: 'Open session in DSH',
      panelChat: 'Panel chat',
      nativeFallback: 'Could not open this session in DSH. Showing the panel chat instead.',
      nativeArchived: 'This session is archived in DSH. You can read it in the panel. To open it in DSH, unarchive it there first.',
      nativeUnknown: 'DSH cannot see this session or is not ready. Showing the panel chat instead.',
      nativeEmpty: 'DSH has no conversation history to show. Showing the panel chat instead.',
      nativeOpening: 'Opening the DSH session…',
      openUnavailable: 'Workspace navigation is not available here (common on phones).',
      unwatch: 'Unwatch',
      pin: 'Pin',
      unpin: 'Unpin',
      renamed: 'Name updated',
      detail: 'Detail',
      back: '← Back to list',
      close: 'Close',
      retry: 'Retry',
      turns: 'turns',
      tools: 'tool calls',
      showTools: 'Show tool calls',
      attention: 'Needs a decision / errors',
      noAttention: 'Nothing needs you right now.',
      answerTitle: 'Waiting for your answer',
      cardTitle: 'Waiting for a tap',
      answerSubmit: 'Submit answers',
      answerSubmitting: 'Submitting…',
      answerStale: 'This question is no longer open (it may have been answered or the turn ended).',
      answerQueued: 'This question is still queued; answer it once it is actually waiting.',
      answerNoQuestions: 'This pending item has no questions to answer.',
      cardRun: 'Review this',
      cardDetails: 'Details',
      cardVerbLabel: 'Action',
      cardRefused: 'Not executed.',
      cardRunning: 'Running…',
      cardNoAction: 'This action card has no action name to run.',
      customPlaceholder: 'Type your own (optional)',
      answered: 'Answers submitted',
      cardDone: 'Done',
      scanTitle: 'Scan to open on your phone',
      qrMissing: 'No QR library on this machine — just open the link.',
      outlineTitle: 'Outline (auto or manual, editable, persisted)',
      outlineEmpty: 'No outline yet. Press "Generate outline" to let the model summarize, then edit and save.',
      outlineDraft: 'Generate outline',
      outlineDrafting: 'Summarizing with the model…',
      outlineDraftDone: 'Outline generated by the model — edit it, then save.',
      outlineSave: 'Save outline',
      outlineSaving: 'Saving…',
      outlineSaved: 'Outline saved',
      outlineDirty: 'Unsaved changes',
      autoDigestTitle: 'Auto-generate outline and summary',
      autoDigestHint: 'On by default: whenever a watched session (or its sub-session) finishes a turn, the steward outline and the watched-session summary are regenerated. Completions during a running generation are coalesced into one follow-up run for the latest completion, so calls never pile up. Turn it off to fall back to the manual buttons.',
      autoDigestOn: 'On (auto)',
      autoDigestOff: 'Off (manual)',
      autoDigestEnable: 'Enable auto-generation',
      autoDigestDisable: 'Disable auto-generation',
      autoDigestBusy: 'Saving…',
      autoDigestSaved: 'Auto-generation setting saved',
      autoDigestFail: 'Could not save the auto-generation setting: ',
      summaryAutoHint: 'Written by the model from the recent turns of each watched session; top-level watched sessions only. By default it regenerates whenever a sub-session finishes; turn it off in Settings to use the manual button.',
      summaryGeneratedByAuto: 'Auto',
      summaryGeneratedByManual: 'Manual',
      askTitle: 'Send a message to this session',
      askPlaceholder: 'Text to send…',
      askSend: 'Send',
      askSending: 'Sending…',
      askQueue: 'Queue (after current turn)',
      askSteer: 'Steer (within current turn)',
      askQueueHint: 'Queue: handled in order after the current turn finishes.',
      askSteerHint: 'Steer: try to deliver it within the current turn.',
      askSent: 'Sent',
      askSentQueue: 'Queued — it will be handled after this turn.',
      askSentSteer: 'Steered into the running turn.',
      askFail: 'Send failed',
      model: 'Model',
      modelSet: 'Switch model',
      modelPick: 'Choose a model to switch to',
      modelSwitching: 'Switching…',
      modelSwitched: 'Model switched',
      modelCatalogFail: 'Could not load the model catalog: ',
      modelCatalogEmpty: 'No models available to switch to.',
      confirmTitle: 'Confirm',
      confirm: 'Run it',
      cancel: 'Cancel',
      typeConfirmPrompt: 'This writes for real. Confirm?',
      image: 'Overview image',
      share: 'Phone link',
      shareCreate: 'Create share link',
      shareStop: 'Stop sharing',
      shareList: 'Active links',
      shareNone: 'No active share links.',
      shareStopped: 'Sharing stopped',
      adopt: 'Make steward',
      adoptCancel: 'Clear steward',
      adopted: 'Steward set',
      adoptCleared: 'Steward cleared',
      confirmAdopt: 'Make {id} the steward? It is the default entry for the phone panel.',
      confirmAdoptClear: 'Clear the steward role from {id}?',
      confirmModel: 'Switch the model of {id} to:',
      modelGlobalWarn: 'The host will also update the global default model to this choice.',
      modelSubagentWarn: 'This is a subagent session: only its own model changes; the global default stays as it is.',
      confirmCard: 'Run "{title}"?',
      confirmCardHint: 'This action runs immediately after you confirm.',
      confirmShareStop: 'Stop this share? The matching phone link will stop working.',
      stopConfirm: 'Stop it',
      shareOptionsTitle: 'Create a phone share link',
      shareMode: 'Permission on the phone',
      shareModeView: 'View only (overview, details)',
      shareModeWrite: 'Can write (send messages, answer questions)',
      shareModeShortView: 'View only',
      shareModeShortWrite: 'Can write',
      shareTtl: 'Link lifetime',
      ttl30: '30 minutes',
      ttl120: '2 hours',
      ttl720: '12 hours',
      ttl1440: '24 hours',
      ttl10080: '7 days',
      ttlCustom: 'Custom (minutes)',
      shareCustomMinutes: 'Minutes (1–10080)',
      shareTtlInvalid: 'Lifetime must be a whole number of minutes between 1 and 10080.',
      shareConfirm: 'Create link',
      shareCreateFail: 'Could not create the share link: ',
      shareCreated: 'Link created',
      shareLinkLabel: 'Link',
      shareCapFail: 'The panel may not open on the phone: ',
      shareWarnTitle: 'This share is not fully ready: ',
      shareShowQr: 'Show QR code',
      shareLinkNote: 'Anyone with the link or QR code can use this panel with the permission above. Only share it with people you trust.',
      minutesUnit: 'minutes',
      status_working: 'Working',
      status_needs: 'Needs you',
      status_queued: 'Queued',
      status_idle: 'Idle',
      status_cold: 'Cold',
      status_unknown: 'Unknown',
      snapshotPartial: 'The saved session list is shown. Some live details are pending; you can also refresh manually.',
      queue: 'queue',
      pressure: 'pressure',
      notFound: 'Session not found',
      loadFail: 'Load failed',
      refreshFailKeep: 'Refresh failed; showing the last snapshot: ',
      loadingDetail: 'Loading session detail…',
      detailLoadFail: 'Could not load detail: ',
      ok: 'Done',
      pinnedTag: 'Pinned',
      pendingQ: 'Questions {n}',
      pendingC: 'Action cards {n}',
      queueN: 'Queued {n}',
      childrenCount: 'Child sessions {n}',
      expand: 'Expand',
      collapse: 'Collapse',
      childMore: 'Deeper sessions were not included in this snapshot.',
      activityLabel: 'Activity',
      manualAddTitle: 'Add a session manually',
      manualPlaceholder: 'Paste a session ID…',
      rename: 'Set alias',
      renameSave: 'Save name',
      aliasPlaceholder: 'Alias (leave empty to use the session title)',
      turnTitle: 'Turn {n}',
      plainText: 'Conversation',
      noTurns: 'This session has no readable turns yet.',
      turnsShown: 'Showing {shown} of {total} turns',
      turnsShownUnknown: 'Showing {shown} turns',
      truncated: 'Earlier content was truncated; only the most recent text is kept.',
      loadMore: 'Load earlier context',
      roleUser: 'User',
      roleAssistant: 'Assistant',
      roleTool: 'Tool call',
      hit_tool_error: 'Tool error',
      hit_subagent_blocked: 'Sub-session blocked',
      watchAdded: 'Added to watch list',
      dismissed: 'Suggestion dismissed',
      unwatchDone: 'Removed from watch list',
      unpinDone: 'Unpinned',
      pinDone: 'Pinned',
      imageFail: 'Could not render the overview: ',
      answerFail: 'Could not submit answers: ',
      unknown: 'Unknown result',
      outlineDraftSkipped: 'You edited the text while drafting; your version was kept.',
      outlineDraftFail: 'Could not generate the outline: ',
      outlineSaveFail: 'Could not save the outline: ',
      modelFail: 'Could not switch the model: ',
      childNoWatchOps: 'This is a child session from an expanded parent; it cannot be watched on its own.',
      childrenLabel: 'Child sessions',
      confirmAdoptShort: 'Switch the steward?',
      confirmTip: 'Click once more to confirm; it will not run twice.',
      confirmUnwatch: 'Remove this session from the watch list?',
      confirmWatch: 'Add this session to the watch list?',
      shareModeViewHint: 'The viewer can read the overview, details and outline.',
      shareModeWriteHint: 'The viewer can answer questions and send messages for you; share only with people you trust.',
      shareNoLink: 'The server did not return a share link; retry or check the warnings below.',
      sideHint: 'Pick a session card on the left to see its details, turns and available actions here.',
      stewardBadge: 'Current steward',
      // 0.3.2 child interaction cards
      interactionsTitle: 'Sub-session exchanges',
      interactionsHint: 'What the steward sent to sub-sessions and what they replied. Click a card to expand.',
      interactionSent: 'Sent',
      interactionReply: 'Sub-session reply',
      interactionNoReply: 'No reply yet',
      interactionCount: 'Sent {n}',
      interactionReplyHas: 'Replied',
      interactionReplyNone: 'No reply yet',
      interactionFailed: 'Send failed',
      interactionOpen: 'Open session',
      interactionAction_ask: 'Message',
      interactionAction_answer: 'Answer question',
      interactionAction_decide: 'Run action card',
      // 0.3.3 summary bar / simple chat / avatar
      summaryOutline: 'Summary',
      summaryNone: 'No steward yet.',
      summaryWorking: 'Running {n}',
      summaryPending: 'Pending {n}',
      summaryTotal: 'Watching {n}',
      detailSimple: 'Simple',
      detailFull: 'Detailed',
      detailModeHint: 'Simple: conversation and sub-session cards only. Detailed: also shows system injections, tool calls and end reasons.',
      avatarTitle: 'Steward avatar',
      avatarPlaceholder: 'Image URL (http/https), or up to 8 characters of text',
      avatarPick: 'Pick image',
      avatarSave: 'Save avatar',
      avatarClear: 'Clear avatar',
      avatarSaved: 'Avatar saved',
      avatarCleared: 'Avatar cleared',
      avatarTooBig: 'Image is too large — use one under about 300KB.',
      avatarFail: 'Could not set avatar: ',
      avatarDefault: '管',
      syncBotAvatar: 'Use Feishu avatar',
      refreshBotAvatar: 'Refresh Feishu avatar',
      restoreAvatar: 'Restore custom avatar',
      stopBotAvatar: 'Stop syncing',
      followingAvatar: 'Using the bot avatar, refreshed every 30 minutes',
      avatarHint: 'Shown on the steward card, detail header and summary bar; stored in the local ledger only.',
      avatarBadType: 'Only PNG, JPEG, WebP and GIF images are supported.',
      avatarReadFail: 'Could not read the image — try again or use an image URL.',
      summaryLabel: 'Steward summary',
      detailMode: 'Chat display mode',
      tabLabel: 'Panel tabs',
      tabSummary: 'Summary',
      tabList: 'List',
      tabChat: 'Chat',
      tabMore: 'More',
      tabSettings: 'Settings',
      tabChatHint: 'Pick a session card in List to see the chat here.',
      settingsHint: 'Pick a session card in List to see its settings here.',
      settingsTitle: 'Session settings',
      morePageTitle: 'More',
      summaryOutlineTitle: 'Steward outline',
      summaryOutlineEmpty: 'No steward outline yet. Generate one in Settings.',
      // 0.3.11：提纲四节标签
      outlineGoal: 'Goal',
      outlineDone: 'Done',
      outlineDoing: 'In progress',
      outlineBlocked: 'Blocked',
      outlineEmptySection: 'None',
      summaryStatLabel: 'Session stats',
      summaryTableTitle: 'Watched session summary',
      summaryGenerate: 'Generate summary',
      summaryRegenerate: 'Regenerate',
      summaryGenerating: 'Summarizing watched sessions…',
      summaryHint: 'Written by the model from the recent turns of each watched session; top-level watched sessions only.',
      summaryEmpty: 'No summary yet. Click Generate to let the model read the watched sessions.',
      summaryFailed: 'Summary failed: ',
      summaryColSituation: 'Situation',
      summaryColDecisions: 'Pending decisions',
      summaryColAcceptance: 'Pending acceptance',
      summaryColSession: 'Session',
      summaryColStatus: 'Status',
      summaryColActive: 'Last active',
      summaryGeneratedAt: 'Generated at {t}',
      summaryOpen: 'Open session',
      summaryActiveJust: 'Active just now',
      summaryActiveNone: '—',
      unreadNew: 'New message',
      askEnterHint: 'Enter to send · Shift+Enter for a new line',
      turnRail: 'Turn navigation',
      turnJump: 'Jump to turn {turn}',
      turnUserMark: 'Turn with a user message',
      toBottom: 'Back to bottom',
      mdLink: 'Link',
      // 0.3 additions
      sysInject: 'System injection',
      sysInjectLines: 'System injection · {n} lines',
      autoNotifyTitle: 'A sub-session finished a task',
      autoNotifyTitlePlural: '{n} sub-sessions finished a task',
      autoNotifyExpand: 'Show notification',
      autoNotifyCollapse: 'Hide notification',
      expandFull: 'Show full text',
      collapseFull: 'Collapse',
      more: 'More',
      less: 'Less',
      overviewPage: 'Overview page',
      overviewLoading: 'Building the overview page…',
      overviewFail: 'Could not open the overview page: ',
      exportImage: 'Export overview image (PNG/HTML)',
      overviewOpenFile: 'Open overview image',
      overviewOpenFolder: 'Open containing folder',
      overviewOpenFail: 'Could not open the overview image: ',
      overviewNoneYet: 'No overview image yet',
      overviewOpened: 'Opened',
      overviewLastAt: 'Latest overview image',
      pollingNote: 'Polling updates',
      liveNote: 'Live',
      reconnectNote: 'Live connection lost, reconnecting…',
      disconnectedNote: 'Disconnected',
      msgPending: 'Sending…',
      msgFailed: 'Send failed — tap to retry',
      retrySend: 'Retry',
      answerNotReady: 'This question is still open (model running); answer it once it is continued.',
      answerDelegated: 'This child session is owned by another live agent (subagent); a human cannot answer it. Put the question in the subagent final result, or let its parent session answer.',
      answerCallerNotLive: 'This session has no live instance right now; cannot answer.',
      answerElsewhere: 'Answered in the native UI',
      answerReadOnly: 'Read-only share viewers cannot submit answers.',
      readOnlyBanner: 'Read-only: share viewers can look, not send messages or answer questions.',
      writeBanner: 'Write mode: share viewers can send messages and answer questions.',
      readOnlyAction: 'This action is not allowed in a read-only share.',
      questionOpen: 'Model running, waiting to continue',
      questionChild: 'Child session',
      shareProbeFail: 'liveshare probe: ',
      shareRetry: 'Retry',
      shareDiagCopy: 'Copy diagnostics',
      shareDiagnostic: 'Diagnostics',
      shareCopied: 'Diagnostics copied',
      shareDiagTitle: 'Share failed',
      shareNoServiceHint: 'liveshare is not installed or not enabled; check the Plugins page.',
      status_delegated: 'Owned by a subagent — cannot answer',
      status_caller_not_live: 'Session is not live',
      status_bad_answer: 'Answer does not match the question',
      status_reply_queued: 'Reply is queued',
      status_not_ready: 'Question is not continued yet',
      status_stale: 'Question is stale',
      // 0.4.0 Feishu share
      feishuTitle: 'Feishu bot',
      feishuHint: 'Push the Steward panel (outline, summary, watched sessions, pending decisions) to Feishu and operate it there; only the bound Feishu user can read or act.',
      feishuUnavailable: 'Feishu channel is not initialised.',
      feishuNoSdk: 'This machine has no Feishu SDK (@larksuiteoapi/node-sdk); long connection is unavailable.',
      feishuAppId: 'App ID',
      feishuAppIdPlaceholder: 'App ID starting with cli_',
      feishuAppSecret: 'App Secret',
      feishuAppSecretPlaceholder: 'Paste App Secret (never echoed)',
      feishuSecretSaved: 'Secret saved (leave blank to keep)',
      feishuDomain: 'Platform',
      feishuDomainFeishu: 'Feishu (China)',
      feishuDomainLark: 'Lark (international)',
      feishuSaveConnect: 'Save and connect',
      feishuQrTitle: 'Create and bind a bot by scanning with Feishu',
      feishuQrHint: 'Scan the QR code with Feishu and confirm: the bot is created, credentials are saved and your Feishu account is bound. No App ID or App Secret needed.',
      feishuQrStart: 'Generate QR code',
      feishuQrRefresh: 'Regenerate QR code',
      feishuQrCancel: 'Cancel scan',
      feishuQrScanHint: 'Scan the QR code with Feishu to create the bot automatically',
      feishuQrWaiting: 'Waiting for scan…',
      feishuQrStarting: 'Requesting a QR code from Feishu…',
      feishuQrSaving: 'Scanned; saving credentials and connecting…',
      feishuQrSuccess: 'Bot created and connected; your Feishu account is bound.',
      feishuQrExpired: 'The QR code expired. Generate a new one.',
      feishuQrCancelled: 'Scan cancelled.',
      feishuQrFailed: 'QR setup failed: ',
      feishuQrLink: 'Cannot scan? Open this link in Feishu',
      feishuQrManual: 'Enter App ID / App Secret manually (advanced, for an existing enterprise app)',
      feishuReconnect: 'Reconnect',
      feishuDisconnect: 'Disconnect',
      feishuConnected: 'Connected',
      feishuConnecting: 'Connecting…',
      feishuStopped: 'Stopped',
      feishuErrorState: 'Error',
      feishuUnconfigured: 'Not configured',
      feishuBindCode: 'Generate bind code',
      feishuBindHint: 'DM the bot in Feishu and send: 绑定 <code>. Only the bound user can view or operate.',
      feishuBound: 'Bound Feishu user',
      feishuUnbound: 'No Feishu user bound yet',
      feishuUnbind: 'Unbind',
      feishuPush: 'Push current panel to Feishu',
      feishuPushDetail: 'Push this session to Feishu',
      feishuSaved: 'Feishu configuration saved',
      feishuSaveFail: 'Could not save Feishu configuration: ',
      feishuPushed: 'Pushed to Feishu',
      feishuPushFail: 'Push failed: ',
      feishuBindGenerated: 'Bind code generated (valid for 10 minutes)',
      feishuBindFail: 'Could not generate bind code: ',
      feishuReset: 'Clear Feishu configuration',
      feishuResetHint: 'Disconnects, removes App Secret and the binding.',
      feishuBot: 'Bot',
      feishuChannelLink: 'Phone share link (Liveshare)',
      feishuChannelBot: 'Push to the Feishu bot',
      feishuChannelBotHint: 'Pushes the whole panel to the bound Feishu chat; buttons and commands work there.',
      feishuChannelNotBound: 'Configure and bind the Feishu section on the More tab first.',
      feishuChannelNotReady: 'Feishu is not connected yet; save and connect on the More tab.',
      feishuChannelLinkHint: 'Creates a web link / QR code that viewers open with their granted permission.',
      feishuChannel: 'Share via',
      feishuCopiedCode: 'Copy code',
    };

    // ───────────────────────────── 样式 ─────────────────────────────

    const CSS = [
      '.stw-week{max-width:940px;margin:0 auto;width:100%;display:grid;grid-template-columns:minmax(0,1fr);box-sizing:border-box;color:var(--stw-cr-ink);line-height:1.55}.stw-week :where(h3,p,ol){margin:0}.stw-week :where(label,article,section,div){min-width:0}.stw-week-box{border:1px solid var(--stw-cr-line);border-radius:10px;background:var(--stw-cr-surface);padding:clamp(9px,2cqw,15px);display:grid;gap:9px;min-width:0}.stw-week-box[open]{display:block}.stw-week-box[open]>ol{margin-block-start:8px;padding-inline-start:22px}.stw-week-row{display:flex;gap:6px 8px;align-items:center;flex-wrap:wrap;min-width:0}.stw-week-row>:is(small,strong){overflow-wrap:anywhere}.stw-week-box :is(label,.stw-textarea,.stw-select){display:block;width:100%;min-width:0;max-width:100%;box-sizing:border-box}.stw-week-box .stw-textarea{margin-top:4px;resize:vertical}.stw-week-item{border-top:1px solid var(--stw-cr-line);padding-top:8px;display:grid;gap:6px}.stw-week-text,.stw-week-diff p,.stw-week-status{white-space:pre-wrap;overflow-wrap:anywhere}.stw-week-status:empty{display:none}.stw-week-status [role=alert]{color:var(--stw-cr-amber)}.stw-week-tag{border-radius:99px;padding:2px 7px;font-size:11px;background:var(--stw-cr-tint);color:var(--stw-cr-accent)}.stw-week-groups,.stw-week-diff{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:8px;align-items:start}.stw-week-diff>div{border:1px solid var(--stw-cr-line);padding:8px;border-radius:6px}.stw-week-diff>div:last-child{background:var(--stw-cr-soft)}.stw-week-diff p{margin:4px 0}.stw-week .stw-btn{min-height:38px}.stw-week small{font-size:12px}.stw-week-nav{margin:0 auto 8px;max-width:940px;display:flex;gap:6px;flex-wrap:wrap}.stw-week-nav .stw-btn[aria-pressed=true]{color:var(--stw-cr-accent);background:var(--stw-cr-tint);border-color:var(--stw-cr-accent)}',
      "\n.stw-cruise-page .stw-generation-grid{grid-template-columns:repeat(auto-fit,minmax(min(100%,145px),1fr));min-width:0}\n.stw-cruise-page .stw-generation-row{min-width:0;max-width:100%;border-color:var(--stw-cr-line);background:var(--stw-cr-surface)}\n.stw-cruise-page .stw-cruise-completion{width:100%;padding:10px;border:1px solid var(--stw-cr-line);border-inline-start:3px solid var(--stw-cr-accent);border-radius:8px;background:var(--stw-cr-surface);display:grid;grid-template-columns:minmax(0,1fr);gap:6px}\n.stw-cruise-completion>.stw-row{gap:4px 8px}\n.stw-cruise-completion>.stw-row .stw-space{display:none}\n.stw-cruise-completion-badge{background:var(--stw-cr-tint);color:var(--stw-cr-accent);border-radius:20px;padding:2px 7px;font-size:11px;line-height:1.4;max-width:100%;overflow-wrap:anywhere}\n.stw-cruise-model-ident{font:11px/1.5 ui-monospace,monospace;overflow-wrap:anywhere}\n",
      "/* Scoped to the three Cruise pages: host drawer, summary, chat, and sidebar keep their own tokens. */\n.stw-cruise-page{color-scheme:light dark;--stw-cr-bg:light-dark(#f4f5fb,#14161e);--stw-cr-surface:light-dark(#fff,#202430);--stw-cr-ink:light-dark(#202744,#ecedff);--stw-cr-muted:light-dark(#4b536d,#b6b9cd);--stw-cr-line:light-dark(#c8cce2,#414459);--stw-cr-accent:light-dark(#4759ba,#b9c4ff);--stw-cr-tint:light-dark(#e6e9fb,#30354b);--stw-cr-amber:light-dark(#844718,#ffd486);--stw-cr-amber-bg:light-dark(#fff0d1,#4a352b);--stw-cr-soft:light-dark(#f0f1fa,#181b27);--stw-border:var(--stw-cr-line);--stw-border-soft:var(--stw-cr-line);--stw-tertiary:var(--stw-cr-muted);--stw-ink:var(--stw-cr-ink);--stw-wash:var(--stw-cr-tint);--stw-hover:var(--stw-cr-tint);--stw-active:var(--stw-cr-tint);color:var(--stw-cr-ink);background:var(--stw-cr-bg);min-width:0;align-items:stretch;gap:12px;padding:clamp(9px,2cqw,20px);overflow-wrap:anywhere}\nhtml[data-ds-theme=dark] .stw-cruise-page{color-scheme:dark}html[data-ds-theme=light] .stw-cruise-page{color-scheme:light}\n.stw-cruise-page :where(.stw-hint,.stw-cruise-head p,small){color:var(--stw-cr-muted)}\n.stw-cruise-head{min-width:0;border:1px solid var(--stw-cr-line);border-radius:12px;padding:13px clamp(10px,3cqw,19px);background:var(--stw-cr-surface);box-shadow:inset 3px 0 var(--stw-cr-accent)}\n.stw-cruise-head :is(h3,p){margin:3px 0 0}.stw-cruise-head h3{font-size:clamp(17px,3cqw,23px);line-height:1.28;letter-spacing:.01em}.stw-cruise-kicker{font:700 10px/1.3 ui-monospace,monospace;letter-spacing:.17em;color:var(--stw-cr-accent)!important}\n.stw-cruise-toolbar,.stw-cruise-group,.stw-cruise-tag-tools,.stw-cruise-lane,.stw-cruise-tags>.stw-tag-section{border:1px solid var(--stw-cr-line);border-radius:9px;padding:10px;background:var(--stw-cr-surface);min-width:0}\n.stw-cruise-toolbar,.stw-cruise-group,.stw-cruise-tool,.stw-cruise-session-info,.stw-cruise-lane,.stw-cruise-tags{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;min-width:0}\n.stw-cruise-tool{padding:10px;background:var(--stw-cr-soft);border:1px solid var(--stw-cr-line);border-radius:7px;justify-items:start}\n.stw-cruise-tool :is(p,pre){margin:0;min-width:0;max-width:100%}.stw-cruise-tool>:is(.stw-settings-section,.stw-section,textarea,label){width:100%;min-width:0}\n.stw-cruise-group>.stw-section{border-radius:7px;background:var(--stw-cr-soft)}\n.stw-cruise-group-title,.stw-cruise-lane h4{font-size:13px;line-height:1.4;margin:0;color:var(--stw-cr-ink)}\n.stw-cruise-group-title{display:flex;align-items:center;gap:6px;padding-bottom:7px;border-bottom:1px solid var(--stw-cr-line)}\n.stw-cruise-group-title::before{content:'';width:6px;height:6px;border-radius:50%;background:var(--stw-cr-accent)}\n.stw-cruise-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,255px),1fr));gap:9px;align-items:start;min-width:0}\n.stw-cruise-lane-head{display:flex;gap:6px;align-items:center;justify-content:space-between;padding:4px 3px;min-width:0}\n.stw-cruise-lane-head span{border-radius:50px;padding:2px 7px;background:var(--stw-cr-tint);color:var(--stw-cr-accent);font:700 11px/1.5 ui-monospace,monospace}\n.stw-cruise-lane[data-stw-lane=action] .stw-cruise-lane-head span{background:var(--stw-cr-amber-bg);color:var(--stw-cr-amber)}\n.stw-cruise-session{padding:6px!important;border:1px solid var(--stw-cr-line)!important;border-radius:8px!important;background:var(--stw-cr-soft)!important}\n.stw-cruise-session .stw-card{min-width:0;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px;align-items:start;background:var(--stw-cr-surface);padding:5px}\n.stw-cruise-session .stw-card>.stw-badge{grid-column:1/-1;justify-self:start}\n.stw-cruise-session .stw-card-main{min-width:0;border-radius:7px;padding:5px;overflow-wrap:anywhere}\n.stw-cruise-session .stw-card-active,.stw-cruise-session .stw-card-main:hover{background:var(--stw-cr-tint)}\n.stw-cruise-session .stw-card-top{display:flex;flex-wrap:wrap;min-width:0;gap:4px}.stw-cruise-session .stw-name{flex:1 1 64px;min-width:0;white-space:normal;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}\n.stw-cruise-session .stw-edit-title{flex:none;min-width:34px;min-height:36px}\n.stw-cruise-session-tag,.stw-cruise-count{color:var(--stw-cr-muted);font-size:12px;min-width:0;overflow-wrap:anywhere}\n.stw-cruise-count{margin-inline-start:auto}\n.stw-cruise-session-info{padding:0 5px}.stw-cruise-session-info:not([open]),.stw-cruise-tag-tools{display:block}\n.stw-cruise-page summary{cursor:pointer;padding-block:3px;color:var(--stw-cr-accent);min-width:0;overflow-wrap:anywhere}\n.stw-cruise-page summary:focus-visible,.stw-cruise-page :is(input,select,textarea,button):focus-visible{outline:2px solid var(--stw-cr-accent);outline-offset:0}\n.stw-cruise-page .stw-btn:not(.stw-btn-danger,.stw-btn-primary,.stw-btn-warn){color:var(--stw-cr-ink);background:var(--stw-cr-surface);border-color:var(--stw-cr-line)}\n.stw-cruise-page :is(.stw-input,.stw-select,.stw-textarea){color:var(--stw-cr-ink);background:var(--stw-cr-surface);border-color:var(--stw-cr-line)}\n.stw-cruise-page :is(.stw-btn-primary,.stw-btn-primary:hover:not(:disabled)){background:var(--stw-cr-accent);color:var(--stw-cr-bg)}\n.stw-cruise-page :is(.stw-cruise-filter,.stw-cruise-view){min-height:34px;font-size:12px;padding:5px 8px}\n.stw-cruise-page .stw-btn[aria-pressed=true]:is(.stw-cruise-filter,.stw-cruise-view){color:var(--stw-cr-accent);border-color:var(--stw-cr-accent);background:var(--stw-cr-tint);font-weight:700}\n.stw-cruise-tool :is(button,input,select,textarea){min-width:0;max-width:100%}\n.stw-cruise-tool :is(button,select):not([class]){font:inherit;color:var(--stw-cr-ink);background:var(--stw-cr-surface);border:1px solid var(--stw-cr-line);border-radius:7px;padding:5px 8px}\n.stw-cruise-tool button:not([class]):disabled{opacity:.55}\n.stw-cruise-tool :is(input:not([type]),textarea){border:1px solid var(--stw-cr-line);border-radius:6px;padding:4px;color:var(--stw-cr-ink);background:var(--stw-cr-surface)}\n.stw-cruise-tool textarea,.stw-cruise-tool pre{width:100%}\n@container steward-panel (max-width:460px){.stw-cruise-page{gap:8px;padding:8px}.stw-cruise-grid{grid-template-columns:minmax(0,1fr)}.stw-cruise-count{margin-inline-start:0}.stw-cruise-group{padding:8px}.stw-cruise-tool{padding:8px}.stw-cruise-page .stw-btn[aria-pressed]{min-height:36px}}\n",
      // live 主题 token 之外的别名一律走 --stw-* 兜底（0.3：不再引用不存在的 token）
      '.stw-page{--stw-border:var(--dsw-alias-border-l2,#d0d7e2);--stw-border-soft:var(--dsw-alias-border-l1,#e5e8ef);--stw-hover:rgba(128,128,128,0.12);--stw-active:rgba(78,134,200,0.14);--stw-tertiary:var(--dsw-alias-label-secondary,#5b6472);--stw-skeleton:rgba(128,128,128,0.08)}',
      '.stw-page *,.stw-page *::before,.stw-page *::after,.stw-actions *{box-sizing:border-box}',
      '.stw-page{height:100%;min-height:0;min-width:0;display:flex;flex-direction:column;overflow:hidden;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);font-size:14px;line-height:1.55}',
      '.stw-header-area{flex:0 0 auto;min-width:0;display:flex;flex-direction:column;gap:6px;padding:8px 12px;border-bottom:1px solid var(--stw-border);max-height:30vh;overflow-y:auto}',
      '.stw-header{display:flex;flex-wrap:wrap;gap:8px;align-items:center;min-width:0}',
      '.stw-title{margin:0;font-size:16px;line-height:1.3;font-weight:650;min-width:0;overflow-wrap:anywhere}',
      '.stw-sub{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);min-width:0;overflow-wrap:anywhere}',
      '.stw-grow{flex:1 1 auto;min-width:0}',
      '.stw-space{flex:1 1 auto;min-width:0}',
      '.stw-hint{font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary);min-width:0;overflow-wrap:anywhere}',
      '.stw-strong{font-weight:600;min-width:0;overflow-wrap:anywhere}',
      '.stw-code{font-size:12px;line-height:1.5;color:var(--stw-tertiary);min-width:0;overflow-wrap:anywhere;word-break:break-all}',
      '.stw-btn{appearance:none;-webkit-appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:40px;max-width:100%;margin:0;padding:8px 12px;border-radius:10px;border:1px solid var(--stw-border);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.35;text-align:left;white-space:normal;overflow-wrap:anywhere;cursor:pointer}',
      '.stw-btn:hover:not(:disabled){background:var(--stw-hover)}',
      '.stw-btn:focus-visible,.stw-input:focus-visible,.stw-select:focus-visible,.stw-textarea:focus-visible,.stw-card-main:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.stw-btn:disabled{opacity:0.5;cursor:not-allowed}',
      '.stw-btn-primary{background:var(--dsw-alias-brand-primary);border-color:transparent;color:var(--dsw-alias-bg-base)}',
      '.stw-btn-primary:hover:not(:disabled){background:var(--dsw-alias-brand-primary);filter:brightness(1.06)}',
      '.stw-btn-warn{background:var(--dsw-alias-state-warn-primary);border-color:transparent;color:var(--dsw-alias-bg-base)}',
      '.stw-btn-warn:hover:not(:disabled){background:var(--dsw-alias-state-warn-primary);filter:brightness(1.06)}',
      '.stw-btn-danger{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}',
      '.stw-btn-active{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}',
      '.stw-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;min-width:0}',
      '.stw-field{display:flex;flex-direction:column;gap:4px;flex:1 1 200px;min-width:0;max-width:100%}',
      '.stw-input,.stw-select,.stw-textarea{display:block;width:100%;min-width:0;max-width:100%;min-height:40px;margin:0;padding:8px 10px;border-radius:10px;border:1px solid var(--stw-border);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:1.5}',
      '.stw-textarea{resize:vertical;min-height:84px;white-space:pre-wrap;overflow-wrap:anywhere}',
      '.stw-check{display:inline-flex;align-items:center;gap:8px;min-height:40px;padding:4px 0;font-size:13px;cursor:pointer;min-width:0}',
      '.stw-check input{width:18px;height:18px;margin:0;flex:0 0 auto;accent-color:var(--dsw-alias-brand-primary)}',
      '.stw-note{padding:8px 10px;border-radius:10px;border:1px solid var(--stw-border);background:var(--dsw-alias-bg-layer-2);font-size:13px;line-height:1.6;min-width:0;overflow-wrap:anywhere;white-space:pre-wrap}',
      '.stw-notice{padding:8px 10px;border-radius:10px;border:1px solid var(--stw-border);font-size:13px;line-height:1.55;min-width:0;overflow-wrap:anywhere;white-space:pre-wrap}',
      '.stw-notice-success{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}',
      '.stw-notice-warn{border-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary)}',
      '.stw-notice-error{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}',
      '.stw-notice-info{border-color:var(--stw-border);color:var(--dsw-alias-label-secondary)}',
      '.stw-main{flex:1 1 auto;min-height:0;min-width:0;display:flex;flex-direction:column;overflow:hidden}',
      '.stw-tabpanel{display:flex;flex-direction:column;min-height:0;min-width:0;flex:1 1 auto;overflow:hidden}',
      '.stw-tabpanel[hidden]{display:none}',
      '.stw-list-page{overflow-y:auto}',
      '.stw-list{display:flex;flex-direction:column;gap:8px;padding:10px;min-width:0}',
      '.stw-tab-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:28px 16px;flex:1 1 auto;min-width:0;text-align:center}',
      // 0.3.5：标签页改细下划线样式（原生对话风），不再是药丸块
      '.stw-tabs{display:flex;flex-wrap:wrap;align-items:stretch;gap:2px;min-width:0;width:100%;padding:0;border:0;border-bottom:1px solid var(--stw-border-soft);background:transparent}',
      '.stw-tab{appearance:none;-webkit-appearance:none;position:relative;display:inline-flex;align-items:center;gap:6px;min-height:36px;margin:0;padding:6px 12px;border:0;border-bottom:2px solid transparent;border-radius:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13.5px;line-height:1.35;cursor:pointer}',
      '.stw-tab:hover:not(.stw-tab-active){color:var(--dsw-alias-label-primary);border-bottom-color:var(--stw-border)}',
      '.stw-tab:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}',
      '.stw-tab-active{color:var(--dsw-alias-label-primary);font-weight:600;border-bottom-color:var(--dsw-alias-brand-primary);background:transparent;box-shadow:none}',
      '.stw-tab-count{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:var(--stw-active);color:var(--dsw-alias-brand-primary);font-size:11px;font-weight:650}',
      '.stw-tabs-left,.stw-tabs-right{display:inline-flex;flex-wrap:wrap;align-items:stretch;gap:2px;min-width:0}',
      '.stw-tabs-right{margin-left:auto}',
      '.stw-chat-page{overflow:hidden}',
      '.stw-chat-block{display:flex;flex-direction:column;gap:10px;min-width:0}',
      '.stw-attention-inline{padding:0;min-width:0}',
      '.stw-detail-wrap{display:flex;flex-direction:column;min-height:0;min-width:0;flex:1 1 auto;overflow:hidden}',
      '.stw-detail-head{flex:0 0 auto;display:flex;flex-direction:column;gap:4px;padding:8px 12px;border-bottom:1px solid var(--stw-border-soft);background:transparent;min-width:0}',
      '.stw-detail-head-row{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;min-width:0}',
      '.stw-detail-body{flex:1 1 auto;min-height:0;min-width:0;overflow-y:auto;padding:14px 16px;display:flex;flex-direction:column;gap:12px}',
      // 0.7.1：滚动区外的悬浮「回到底部」圆按钮；滚动容器本身保持不变，按钮不随内容滚动
      '.stw-chat-stage{position:relative;flex:1 1 auto;min-height:0;min-width:0;display:flex;flex-direction:column}',
      '.stw-to-bottom-slot{position:absolute;right:max(18px,calc((100% - 920px) / 2));bottom:14px;z-index:8;display:flex;justify-content:flex-end;pointer-events:none}',
      '.stw-to-bottom{display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;min-width:0;margin:0;padding:0;border:0;border-radius:50%;background:var(--dsw-alias-button-floating-fill,var(--dsw-alias-bg-layer-1,#fff));color:var(--dsw-alias-label-primary,var(--stw-ink));box-shadow:var(--dsw-elevation-panel,0 4px 14px rgba(23,43,78,.18));font:inherit;cursor:pointer;pointer-events:auto;transition:background-color .14s ease,transform .14s ease}',
      '.stw-to-bottom:hover{background:var(--dsw-alias-button-floating-hover,var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-layer-1,#fff)))}',
      '.stw-to-bottom:active{transform:scale(.96)}',
      '.stw-to-bottom:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,var(--stw-ink));outline-offset:2px}',
      '@media(max-width:600px){.stw-to-bottom-slot{right:12px;bottom:12px}}',
      '.stw-composer{flex:0 0 auto;display:flex;flex-direction:column;gap:8px;padding:10px 14px 12px;border-top:1px solid var(--stw-border-soft);background:transparent;min-width:0}',
      '.stw-composer textarea{min-height:56px;max-height:30vh}',
      '.stw-composer-input{min-height:52px;max-height:30vh;padding:10px 12px;border-radius:14px;border:1px solid var(--stw-border);background:var(--dsw-alias-bg-layer-2);resize:vertical}',
      '.stw-composer-input:focus{outline:none;border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 2px var(--stw-active)}',
      '.stw-composer .stw-btn-primary{min-width:84px;border-radius:12px}',
      '.stw-card{display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-radius:12px;border:1px solid var(--stw-border);background:var(--dsw-alias-bg-layer-1);min-width:0}',
      '.stw-card-active{border-color:var(--dsw-alias-brand-primary);background:var(--stw-active)}',
      '.stw-card-child{background:var(--dsw-alias-bg-layer-2)}',
      '.stw-card-main{display:flex;flex-direction:column;gap:4px;width:100%;min-width:0;margin:0;padding:0;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}',
      '.stw-card-main:disabled{opacity:0.6;cursor:default}',
      '.stw-card-top{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;min-width:0}',
      '.stw-name{font-size:15px;line-height:1.4;font-weight:600;min-width:0;flex:1 1 auto;overflow-wrap:anywhere}',
      '.stw-badge{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;border:1px solid var(--stw-border);background:var(--dsw-alias-bg-layer-2);font-size:12px;line-height:1.5;white-space:nowrap;flex:0 0 auto}',
      '.stw-dot{display:inline-block;width:8px;height:8px;border-radius:50%;flex:0 0 auto}',
      '.stw-chip{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);min-width:0;overflow-wrap:anywhere}',
      '.stw-pending{font-size:13px;line-height:1.5;font-weight:600;color:var(--dsw-alias-state-warn-primary);min-width:0;overflow-wrap:anywhere}',
      '.stw-tree{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.stw-node{display:flex;flex-direction:column;gap:6px;min-width:0}',
      '.stw-section{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.stw-section-title{font-size:15px;line-height:1.4;font-weight:650;min-width:0;overflow-wrap:anywhere}',
      '.stw-block{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:12px;border:1px solid var(--stw-border);background:var(--dsw-alias-bg-layer-1);min-width:0}',
      '.stw-block-warn{border-color:var(--dsw-alias-state-warn-primary)}',
      '.stw-block-error{border-color:var(--dsw-alias-state-error-primary)}',
      '.stw-pre{font-size:13px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;min-width:0;max-width:100%;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.stw-chat-area{position:relative;display:flex;gap:8px;align-items:flex-start;width:100%;max-width:920px;margin:auto}',
      '.stw-chat-list{display:grid;gap:24px;min-width:0;flex:1}',
      // 0.7.1：参照 DSH 原生 TurnNavigator 的固定节距刻度轨道（10px 一格），而不是堆叠编号方块。
      // 外层 wrap 负责吸顶居中并承载悬停预览；轨道自身独立滚动（保留 sticky/overflow 声明以满足既有样式断言）。
      '.stw-turn-rail-wrap{position:sticky;top:50%;transform:translateY(-50%);flex:none;align-self:flex-start;display:flex;flex-direction:column;width:28px;max-height:min(52vh,380px)}',
      '.stw-turn-rail{position:sticky;top:0;flex:1 1 auto;min-height:0;display:flex;flex-direction:column;gap:0;width:100%;max-height:inherit;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:none;padding:6px 0;border-radius:8px;background:transparent}',
      '.stw-turn-rail::-webkit-scrollbar{display:none}',
      '.stw-turn-dot{position:relative;flex:none;display:block;width:28px;height:10px;min-width:0;margin:0;padding:0;border:0;border-radius:8px;background:transparent;color:transparent;font:0/0 system-ui;cursor:pointer}',
      '.stw-turn-dot::before{content:"";position:absolute;top:50%;left:0;width:20px;height:2px;border-radius:2px;background:var(--dsw-alias-border-l4,var(--stw-border));transform:translateY(-50%) scaleX(.6);transform-origin:left center;transition:transform .14s ease,background-color .14s ease}',
      '.stw-turn-dot-user::before{background:var(--dsw-alias-brand-primary,var(--stw-ink));opacity:.68}',
      '.stw-turn-dot:hover::before,.stw-turn-dot:focus-visible::before{transform:translateY(-50%) scaleX(.9);background:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));opacity:1}',
      '.stw-turn-dot:focus-visible{outline:none}',
      '.stw-turn-dot:focus-visible::after{content:"";position:absolute;inset:0 auto 0 0;width:20px;border-radius:4px;outline:1px solid var(--dsw-focus-ring-color,var(--dsw-alias-brand-primary));outline-offset:-1px}',
      '.stw-turn-dot-active::before{transform:translateY(-50%) scaleX(1);background:var(--dsw-alias-label-primary,var(--stw-ink));opacity:1}',
      '.stw-turn-dot-inner{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}',
      // 0.7.1：参照 DSH TurnNavigator 的悬停/聚焦预览（prompt 1 行 + response 3 行），浮在正文之上、不拦截指针
      '.stw-rail-preview{position:absolute;left:40px;z-index:7;display:flex;flex-direction:column;gap:4px;width:300px;max-width:calc(100% - 48px);padding:10px 12px;border-radius:12px;background:var(--dsw-alias-bg-layer-1,var(--stw-wash));color:var(--dsw-alias-label-primary,var(--stw-ink));box-shadow:var(--dsw-elevation-panel,var(--stw-elevation));transform:translateY(-50%);pointer-events:none;overflow:hidden}',
      '.stw-rail-preview-prompt,.stw-rail-preview-response{display:-webkit-box;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}',
      '.stw-rail-preview-prompt{font-size:13px;font-weight:600;line-height:1.45;-webkit-line-clamp:1}',
      '.stw-rail-preview-response{margin-top:0;font-size:12px;line-height:1.55;color:var(--dsw-alias-label-caption,var(--dsw-alias-label-secondary));-webkit-line-clamp:3}',
      '@media(max-width:720px){.stw-rail-preview{display:none}}',
      '.stw-turn{display:flex;flex-direction:column;gap:14px;min-width:0;scroll-margin-top:24px}',
      '.stw-tag-section{display:grid;min-width:0;gap:8px;border:1px solid var(--stw-border-soft);border-radius:12px;padding:10px}.stw-tag-section>summary{cursor:pointer;font-weight:600;color:var(--stw-ink)}.stw-tag-section:has(:focus-visible){border-color:var(--stw-ink)}.stw-chat-block{flex-shrink:0}',
      '.stw-tag-section-pinned{border-color:var(--dsw-alias-brand-primary)}',
      '.stw-side-entry{display:flex;align-items:center;min-width:0;gap:2px}',
      '.stw-menu-actions{display:flex;flex-direction:column;gap:8px}',
      '.stw-menu-actions .stw-btn{width:100%;justify-content:flex-start}',
      '.stw-edit-title{background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;border:0;padding:4px;font:18px/1 system-ui;border-radius:8px;min-width:28px;min-height:32px}',
      '.stw-edit-title:hover,.stw-edit-title:focus-visible{background:var(--stw-wash);color:var(--stw-ink)}',
      '.stw-memo-group,.stw-memo-archive{border-top:1px solid var(--stw-border-soft);padding:6px 0}',
      '.stw-memo-group summary,.stw-memo-archive summary{cursor:pointer;font-size:13px;color:var(--stw-ink);font-weight:600;padding:6px;overflow-wrap:anywhere}',
      '.stw-memo-editor select.stw-input{flex:0 1 32%;max-width:140px}',
      '@media(max-width:720px){.stw-side-entry{flex:none}.stw-side-list>.stw-tag-section{flex:none;max-height:24vh;overflow:auto;max-width:76vw}.stw-chat-area{gap:6px}.stw-turn-rail-wrap{width:24px;max-height:min(42vh,300px)}.stw-rail-preview{left:34px}.stw-turn-dot{width:24px;height:10px}.stw-turn-dot::before,.stw-turn-dot:focus-visible::after{width:18px}}',
      '@media(prefers-reduced-motion:reduce){.stw-turn-dot::before,.stw-to-bottom{transition:none}}',
      // 0.3.5：原生对话风——无边框轻气泡：管家靠左纯文本带头像，用户靠右浅色气泡
      '.stw-msg-row{display:flex;align-items:flex-start;gap:8px;min-width:0}',
      '.stw-msg-row-user{justify-content:flex-end}',
      '.stw-msg-row-assistant{justify-content:flex-start}',
      '.stw-msg-avatar{flex:0 0 auto;display:inline-flex;align-items:flex-start;margin-top:2px}',
      '.stw-msg{display:flex;flex-direction:column;gap:4px;min-width:0;max-width:min(86%,700px);padding:8px 12px;border-radius:16px;background:var(--dsw-alias-bg-layer-2);border:0;overflow-wrap:anywhere}',
      '.stw-msg-user{background:var(--stw-active);border:0;border-bottom-right-radius:6px;padding:8px 14px}',
      '.stw-msg-assistant{background:transparent;border:0;border-radius:0;padding:2px 0;max-width:min(90%,720px)}',
      '.stw-msg-assistant:has(.stw-interaction){width:100%;max-width:min(96%,720px);padding:4px 0}',
      '.stw-msg-row-user .stw-msg{max-width:min(80%,600px)}',
      '.stw-msg-tool{background:var(--stw-skeleton);padding:6px 10px;border-radius:10px}',
      '.stw-msg-pending{opacity:0.65}',
      '.stw-msg-failed{box-shadow:inset 0 0 0 1px var(--dsw-alias-state-error-primary)}',
      '.stw-msg-sys{background:var(--stw-skeleton);border:0;border-radius:8px}',
      '.stw-msg-sys-head{display:flex;align-items:center;gap:6px;width:100%;min-height:32px;margin:0;padding:4px 8px;border:0;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;text-align:left;cursor:pointer}',
      // 0.3.6：自动通知既不是用户消息（右）也不是管家回复（左），是一条居中的折叠提示条。
      '.stw-notify{display:flex;flex-direction:column;align-items:center;gap:6px;width:100%;margin:2px 0}',
      '.stw-notify-head{display:inline-flex;align-items:center;justify-content:center;gap:6px;max-width:min(90%,520px);min-height:28px;margin:0;padding:3px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1.4;text-align:center;cursor:pointer}',
      '.stw-notify-head:hover{border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-primary)}',
      '.stw-notify-body{width:min(100%,640px);margin:0;padding:8px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere}',
      '.stw-fold-btn{align-self:flex-start;min-height:32px;margin:0;padding:2px 6px;border:0;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:12px;cursor:pointer}',
      '.stw-msg-who{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary)}',
      '.stw-msg-body{font-size:14px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;min-width:0}',
      '.stw-msg-body.stw-md{white-space:normal}',
      '.stw-msg-body.clamped{display:-webkit-box;-webkit-line-clamp:8;-webkit-box-orient:vertical;overflow:hidden}',
      // 0.3.4 Markdown
      '.stw-md-p{margin:0 0 6px;min-width:0}',
      '.stw-md-p:last-child,.stw-md-list:last-child,.stw-md-pre:last-child,.stw-md-quote:last-child{margin-bottom:0}',
      '.stw-md-h{margin:8px 0 4px;line-height:1.35;font-weight:650}',
      '.stw-md-h1{font-size:19px}.stw-md-h2{font-size:17px}.stw-md-h3{font-size:15.5px}',
      '.stw-md-h4,.stw-md-h5,.stw-md-h6{font-size:14px}',
      '.stw-md-list{margin:0 0 6px;padding-left:22px;display:flex;flex-direction:column;gap:2px}',
      '.stw-md-li{min-width:0;overflow-wrap:anywhere}',
      '.stw-md-pre{margin:0 0 6px;padding:9px 11px;border-radius:10px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--stw-border);overflow-x:auto;max-width:100%;font-size:13px;line-height:1.55;white-space:pre;overflow-wrap:normal}',
      '.stw-md-codeblock{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;color:var(--dsw-alias-label-primary)}',
      '.stw-md-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:13px;padding:1px 5px;border-radius:5px;background:var(--stw-skeleton);border:1px solid var(--stw-border-soft)}',
      '.stw-md-link{color:var(--dsw-alias-brand-primary);text-decoration:underline;overflow-wrap:anywhere}',
      '.stw-md-quote{margin:0 0 6px;padding:2px 0 2px 10px;border-left:3px solid var(--stw-border);color:var(--dsw-alias-label-secondary);min-width:0}',
      '.stw-md-hr{border:0;border-top:1px solid var(--stw-border);margin:8px 0}',
      // 0.3.7：Markdown 表格（横向可滚动，避免把气泡撑爆）
      '.stw-md-table-wrap{margin:0 0 6px;max-width:100%;overflow-x:auto}',
      '.stw-md-table{border-collapse:collapse;width:100%;min-width:320px;font-size:13px;line-height:1.55;table-layout:auto}',
      '.stw-md-td{padding:6px 10px;border:1px solid var(--stw-border);vertical-align:top;min-width:70px;max-width:360px;overflow-wrap:anywhere;word-break:break-word}',
      '.stw-md-th{font-weight:650;background:var(--stw-skeleton);white-space:nowrap}',
      '.stw-md-td.stw-md-td{padding:6px 10px}',
      '.stw-md-table-wrap:last-child{margin-bottom:0}',
      // 0.3.7：常用会话汇总表（每个常用会话一行：大致情况 / 待拍板 / 待验收）
      '.stw-table-wrap{margin:0;max-width:100%;overflow-x:auto}',
      '.stw-summary-table{border-collapse:collapse;width:100%;min-width:560px;font-size:13px;line-height:1.55;table-layout:auto}',
      '.stw-th{padding:7px 10px;border:1px solid var(--stw-border);background:var(--stw-skeleton);font-weight:650;text-align:left;white-space:nowrap}',
      '.stw-td{padding:7px 10px;border:1px solid var(--stw-border);vertical-align:top;min-width:90px;max-width:420px;overflow-wrap:anywhere;word-break:break-word}',
      '.stw-tr:nth-child(even) .stw-td{background:var(--stw-skeleton)}',
      // 0.3.9：汇总表的状态 / 活跃时间突出样式
      '.stw-summary-table .stw-tr-needs .stw-td{background:rgba(229,72,77,.08)}',
      '.stw-summary-table .stw-tr-needs .stw-td:first-child{box-shadow:inset 3px 0 0 var(--dsw-alias-state-error-primary,#e5484d)}',
      '.stw-summary-table .stw-tr-working .stw-td{background:rgba(245,165,36,.08)}',
      '.stw-summary-table .stw-tr-working .stw-td:first-child{box-shadow:inset 3px 0 0 var(--dsw-alias-state-warn-primary,#f5a524)}',
      '.stw-status-cell{display:flex;align-items:center;gap:6px;flex-wrap:wrap}',
      '.stw-status-cell .stw-badge{font-weight:650;font-size:12.5px}',
      '.stw-activity{display:inline-flex;align-items:center;gap:4px;white-space:nowrap;font-variant-numeric:tabular-nums;font-size:12.5px}',
      '.stw-act-hot{color:var(--dsw-alias-state-success-primary);font-weight:650}',
      '.stw-act-warm{color:var(--dsw-alias-state-warn-primary);font-weight:600}',
      '.stw-act-cool{color:var(--dsw-alias-label-secondary)}',
      '.stw-act-none{color:var(--dsw-alias-label-tertiary)}',
      '.stw-act-dot-hot{background:var(--dsw-alias-state-success-primary)}',
      '.stw-overview-result{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:6px;min-width:0}',
      '.stw-overview-path{flex:1 1 200px;min-width:0;font-size:12px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere;word-break:break-all}',
      '.stw-link-btn{appearance:none;-webkit-appearance:none;display:inline-block;margin:0;padding:0;border:0;border-radius:0;background:transparent;color:var(--dsw-alias-brand-primary);font:inherit;font-size:13px;line-height:1.5;text-align:left;text-decoration:underline;cursor:pointer}',
      '.stw-link-btn:hover:not(:disabled){filter:brightness(1.1)}',
      '.stw-link-btn:disabled{opacity:0.5;cursor:not-allowed}',
      // 0.3.7：两栏外壳（左：常用会话列表；右：五标签/对话）——按 design/prototype.html 改版
      '.stw-shell{display:flex;flex:1 1 auto;min-height:0;min-width:0;gap:0}',
      '.stw-side{flex:0 0 auto;width:232px;min-width:0;max-width:232px;display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--stw-border-soft);background:var(--dsw-alias-bg-layer-1)}',
      '.stw-side-head{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;gap:6px;padding:8px 10px;border-bottom:1px solid var(--stw-border-soft);min-width:0}',
      '.stw-side-list{flex:1 1 auto;min-height:0;overflow-y:auto;display:flex;flex-direction:column;padding:6px;gap:2px}',
      '.stw-side-item{appearance:none;-webkit-appearance:none;display:flex;align-items:flex-start;gap:8px;width:100%;min-width:0;margin:0;padding:8px;border:0;border-bottom:1px solid var(--stw-border-soft);border-radius:8px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer}',
      '.stw-side-item:hover{background:var(--stw-hover)}',
      '.stw-side-item:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}',
      '.stw-side-item-active{background:var(--stw-active);box-shadow:inset 2px 0 0 var(--dsw-alias-brand-primary)}',
      '.stw-side-item-body{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 auto}',
      '.stw-side-item-top{display:flex;align-items:center;gap:6px;min-width:0}',
      '.stw-side-item-name{flex:1 1 auto;min-width:0;font-size:13px;line-height:1.4;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.stw-side-pin{flex:0 0 auto;font-size:10px;line-height:1.4;padding:0 5px;border-radius:999px;border:1px solid var(--stw-border-soft);color:var(--dsw-alias-label-secondary)}',
      // 0.3.8：总管家有新回复时侧栏条目的未读小红点
      '.stw-side-unread{display:inline-block;flex:0 0 auto;width:8px;height:8px;margin:0 1px;border-radius:50%;background:var(--dsw-alias-state-error-primary,#e5484d)}',
      '.stw-side-item-sub{font-size:11.5px;line-height:1.45;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}',
      '.stw-shell-main{flex:1 1 auto;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden}',
      '.stw-shell-main>.stw-main{flex:1 1 auto;min-height:0}',
      '.stw-work-head{flex:0 0 auto;display:flex;flex-direction:column;gap:6px;min-width:0;padding:10px 14px 8px;border-bottom:1px solid var(--stw-border-soft);max-height:30vh;overflow-y:auto}',
      '.stw-work-head .stw-tabs{border-bottom:0}',
      '.stw-shell-side-hidden .stw-side{display:none}',
      '.stw-btn-ghost{min-height:32px;padding:4px 8px;border-color:transparent;background:transparent;color:var(--dsw-alias-label-secondary)}',
      '@media (max-width:720px){.stw-shell{flex-direction:column}.stw-side{width:auto;max-width:none;max-height:34vh;border-right:0;border-bottom:1px solid var(--stw-border-soft)}.stw-side-list{flex-direction:row;overflow-x:auto;overflow-y:hidden}.stw-side-item{flex:0 0 auto;width:190px;border-bottom:0}.stw-side-item-active{box-shadow:inset 0 2px 0 var(--dsw-alias-brand-primary)}}',
      '.stw-page{container:steward-panel / inline-size}',
      '.stw-side-list>.stw-tag-section{grid-template-columns:minmax(0,1fr);min-width:0}.stw-side-list>.stw-tag-section>summary{overflow-wrap:anywhere}',
      '.stw-side-entry{display:grid;grid-template-columns:minmax(0,1fr) auto}.stw-side-entry>.stw-side-item{min-width:0;width:100%}.stw-side-entry>.stw-edit-title{justify-self:end}',
      '@container steward-panel (max-width:720px){.stw-shell{flex-direction:column}.stw-side{width:100%;max-width:100%;max-height:34vh;border-right:0;border-bottom:1px solid var(--stw-border-soft)}.stw-side-list{flex-direction:row;overflow-x:auto;overflow-y:hidden}.stw-side-list>.stw-tag-section,.stw-side-list>.stw-side-entry{flex:0 0 min(230px,85cqw);max-width:85cqw}.stw-side-list>.stw-tag-section{max-height:24vh;overflow-y:auto}.stw-side-item-active{box-shadow:inset 0 2px 0 var(--dsw-alias-brand-primary)}}',
      '.stw-md-strong{font-weight:650}',
      '.stw-md-em{font-style:italic}',
      '.stw-md-del{text-decoration:line-through;color:var(--dsw-alias-label-secondary)}',
      '.stw-msg-note{font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary);padding:2px 0;white-space:pre-wrap;overflow-wrap:anywhere}',
      '.stw-msg-result{font-size:13px;line-height:1.6;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere;min-width:0;padding:2px 0}',
      '.stw-msg-text{font-size:14px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;min-width:0}',
      '.stw-interactions{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.stw-interactions-cap{font-size:11.5px;line-height:1.4;color:var(--dsw-alias-label-secondary);padding-left:2px}',
      // 0.3.3：摘要条 / 头像 / 简洁-详细模式切换
      '.stw-memos{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(290px,100%),1fr));gap:14px;flex:none}',
      '.stw-memo-box{min-width:0;display:flex;flex-direction:column;gap:10px;padding:15px;border-radius:16px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--stw-border-soft);border-top:3px solid #169781}',
      '.stw-memo-box+ .stw-memo-box{border-top-color:#cc8521}.stw-memo-box summary{cursor:pointer;color:var(--stw-tertiary);font-size:13px;padding:8px 0}',
      '.stw-memo-line{display:flex;gap:10px;align-items:flex-start;padding:9px 2px;min-height:44px;border-top:1px solid var(--stw-border-soft);cursor:pointer;overflow-wrap:anywhere}',
      '.stw-memo-line input{width:20px;height:20px;accent-color:#158671;flex:none;margin-top:4px}.stw-memo-line s{display:block;color:var(--stw-tertiary)}',
      '.stw-memo-editor{display:flex;gap:6px}.stw-memo-editor .stw-input{min-width:0;flex:1;width:0}.stw-memo-list{max-height:320px;overflow:auto}',
      '.stw-summary{flex:1 1 auto;min-height:0;min-width:0;display:flex;flex-direction:column;gap:14px;padding:16px 14px;overflow-y:auto;align-self:stretch}',
      // 0.3.12：摘要页是固定高度的纵向 flex 滚动区——子块一律不许被压缩（flex-shrink:0），否则提纲一长就会被压扁、
      // 内容溢出压在下方汇总表上（0.3.11 的四节提纲更容易触发）。滚动交给 .stw-summary 自己。
      '.stw-summary>*{flex:0 0 auto;min-width:0}',
      '.stw-summary-hero{display:flex;flex-wrap:wrap;align-items:center;gap:10px;min-width:0}',
      '.stw-summary-id{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1 1 160px}',
      '.stw-summary-outline-block{flex:0 0 auto;min-height:auto}',
      '.stw-summary-block{flex:0 0 auto;min-width:0}',
      '.stw-summary-outline-text{font-size:15px;line-height:1.8;white-space:pre-wrap;overflow-wrap:anywhere;min-width:0;padding:12px 14px;border-radius:10px;border:1px solid var(--stw-border);background:var(--dsw-alias-bg-layer-1)}',
      // 0.3.11：提纲按「目标 / 已完成 / 正在做 / 阻碍」四节，彩色标签开头，字号与间距加大
      '.stw-outline{flex:0 0 auto;display:flex;flex-direction:column;gap:12px;min-width:0}',
      '.stw-outline-rest{font-size:15px;line-height:1.8;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary);padding:2px 2px 0;min-width:0}',
      '.stw-outline-section{flex:0 0 auto;display:flex;flex-direction:column;align-items:flex-start;gap:8px;padding:12px 14px;border-radius:12px;border:1px solid var(--stw-border);border-left-width:4px;background:var(--dsw-alias-bg-layer-1);min-width:0}',
      '.stw-outline-tag{display:inline-flex;align-items:center;padding:3px 12px;border-radius:999px;font-size:14px;line-height:1.5;font-weight:700;letter-spacing:0.02em;white-space:nowrap;flex:0 0 auto}',
      '.stw-outline-body{font-size:16px;line-height:1.9;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;min-width:0;width:100%}',
      '.stw-outline-empty{color:var(--dsw-alias-label-tertiary)}',
      '.stw-outline-section-goal{border-left-color:var(--dsw-alias-state-success-primary,#2e9b57)}',
      '.stw-outline-tag-goal{background:color-mix(in srgb,var(--dsw-alias-state-success-primary,#2e9b57) 22%,transparent);color:var(--dsw-alias-state-success-primary,#2e9b57)}',
      '.stw-outline-section-done{border-left-color:var(--dsw-alias-brand-primary,#4e86c8)}',
      '.stw-outline-tag-done{background:color-mix(in srgb,var(--dsw-alias-brand-primary,#4e86c8) 22%,transparent);color:var(--dsw-alias-brand-primary,#4e86c8)}',
      '.stw-outline-section-doing{border-left-color:var(--dsw-alias-state-warn-primary,#e2a548)}',
      '.stw-outline-tag-doing{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary,#e2a548) 22%,transparent);color:var(--dsw-alias-state-warn-primary,#e2a548)}',
      '.stw-outline-section-blocked{border-left-color:var(--dsw-alias-state-error-primary,#e5484d)}',
      '.stw-outline-tag-blocked{background:color-mix(in srgb,var(--dsw-alias-state-error-primary,#e5484d) 22%,transparent);color:var(--dsw-alias-state-error-primary,#e5484d)}',
      '.stw-stat{padding:4px 10px;border:1px solid var(--stw-border);border-radius:999px;background:var(--dsw-alias-bg-layer-2)}',
      '.stw-summary-name{font-size:14px;line-height:1.4;font-weight:650;min-width:0;overflow-wrap:anywhere}',
      '.stw-summary-meta{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;min-width:0}',
      '.stw-summary-warn{color:var(--dsw-alias-state-warn-primary)}',
      '.stw-summary-outline{flex:1 1 160px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.stw-avatar{display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;width:28px;height:28px;border-radius:50%;overflow:hidden;border:1px solid var(--stw-border);background:var(--dsw-alias-bg-layer-2);font-size:14px;line-height:1;color:var(--dsw-alias-label-primary)}',
      '.stw-avatar-md{width:36px;height:36px;font-size:18px}',
      '.stw-avatar-lg{width:56px;height:56px;font-size:28px}',
      '.stw-avatar img{width:100%;height:100%;object-fit:cover;display:block}',
      '.stw-avatar-text{display:flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.02;letter-spacing:0;white-space:pre;text-align:center}',
      '.stw-mode-toggle{display:inline-flex;flex-wrap:wrap;gap:0;padding:2px;border-radius:10px;border:1px solid var(--stw-border);background:var(--dsw-alias-bg-layer-2);align-self:flex-start}',
      '.stw-mode-btn{appearance:none;-webkit-appearance:none;margin:0;min-height:32px;padding:4px 12px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1.4;cursor:pointer}',
      '.stw-mode-btn-active{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-weight:600}',
      '.stw-mode-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.stw-visually-hidden{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}',
      '.stw-disabled{opacity:0.5;cursor:not-allowed}',
      '.stw-interaction{display:flex;flex-direction:column;gap:6px;margin-top:4px;padding:8px 10px;border-radius:12px;border:1px solid var(--stw-border-soft);background:var(--dsw-alias-bg-layer-2);min-width:0}',
      '.stw-interaction-head{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;width:100%;min-height:36px;margin:0;padding:0;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}',
      '.stw-interaction-name{font-size:14px;font-weight:600;flex:1 1 auto;min-width:0;overflow-wrap:anywhere}',
      '.stw-interaction-body{display:flex;flex-direction:column;gap:6px;padding-top:6px;border-top:1px solid var(--stw-border-soft);min-width:0}',
      '.stw-interaction .stw-msg{max-width:100%;border-radius:10px;border-bottom-right-radius:10px;border-bottom-left-radius:10px}',
      '.stw-interaction .stw-msg-assistant{background:var(--dsw-alias-bg-layer-1);padding:6px 10px}',
      '.stw-interaction-label{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary);min-width:0;overflow-wrap:anywhere}',
      // 0.3.5：设置页 / 更多页
      '.stw-settings-page{flex:1 1 auto;min-height:0;overflow-y:auto;padding:14px 16px;display:flex;flex-direction:column;gap:16px;min-width:0}',
      '.stw-settings{display:flex;flex-direction:column;gap:16px;min-width:0;max-width:760px;width:100%}',
      '.stw-settings-section{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.stw-settings-head{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;min-width:0}',
      '.stw-more-page{flex:1 1 auto;min-height:0;overflow-y:auto;padding:14px 16px;display:flex;flex-direction:column;gap:16px;min-width:0}',
      '.stw-q{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.stw-q-title{font-size:14px;line-height:1.55;font-weight:600;min-width:0;overflow-wrap:anywhere}',
      '.stw-options{display:flex;flex-direction:column;gap:6px;min-width:0}',
      '.stw-option{display:flex;flex-direction:column;align-items:flex-start;gap:2px;width:100%;min-height:44px;padding:8px 10px;border-radius:10px;border:1px solid var(--stw-border);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer;min-width:0;overflow-wrap:anywhere}',
      '.stw-option:hover:not(:disabled){background:var(--stw-hover)}',
      '.stw-option[aria-checked="true"]{border-color:var(--dsw-alias-brand-primary);background:var(--stw-active)}',
      '.stw-option:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.stw-option:disabled{opacity:0.5;cursor:not-allowed}',
      '.stw-option-label{font-size:14px;font-weight:600;line-height:1.45;min-width:0;overflow-wrap:anywhere}',
      '.stw-option-desc{font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary);min-width:0;overflow-wrap:anywhere}',
      '.stw-share{display:flex;flex-direction:column;gap:10px;min-width:0}',
      '.stw-share-warn{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px;font-size:13px;line-height:1.5;color:var(--dsw-alias-state-warn-primary);min-width:0;overflow-wrap:anywhere}',
      '.stw-link{color:var(--dsw-alias-brand-primary);font-size:13px;line-height:1.5;overflow-wrap:anywhere;word-break:break-all;min-width:0}',
      '.stw-qr{width:100%;max-width:240px;margin:0 auto;padding:8px;border-radius:10px;background:#fff;color:#000;min-width:0}',
      '.stw-qr svg{display:block;width:100%;height:auto}',
      '.stw-share-item{display:flex;flex-direction:column;gap:8px;padding:10px 0;border-top:1px solid var(--stw-border);min-width:0}',
      '.stw-overlay{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px;background:var(--dsw-alias-bg-overlay,rgba(0,0,0,0.55));overflow-y:auto}',
      '.stw-dialog{width:min(460px,100%);max-height:80vh;overflow-y:auto;display:flex;flex-direction:column;gap:12px;padding:16px;border-radius:14px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1,#ffffff);color:var(--dsw-alias-label-primary);min-width:0;box-shadow:0 12px 40px rgba(0,0,0,0.35)}',
      '.stw-dialog-title{font-size:16px;line-height:1.4;font-weight:650;min-width:0;overflow-wrap:anywhere}',
      '.stw-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0;max-width:100%}',
      '.stw-actions .stw-btn{min-height:40px;padding:6px 10px}',
      '.stw-actions-error{flex:1 1 100%;font-size:12px;line-height:1.5;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}',
      '.stw-back{display:inline-flex}',
      '.stw-conn{font-size:12px;line-height:1.4;color:var(--dsw-alias-label-secondary);white-space:nowrap}',
      '.stw-conn-warn{color:var(--dsw-alias-state-warn-primary)}',
      '.stw-conn-error{color:var(--dsw-alias-state-error-primary)}',
      '.stw-banner{padding:6px 12px;font-size:12px;line-height:1.45;border-bottom:1px solid var(--stw-border);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}',
      '.stw-banner-warn{color:var(--dsw-alias-state-warn-primary)}',
      '.stw-more{display:flex;flex-direction:column;gap:6px;min-width:0}',
      '@media (max-width:899px){.stw-composer textarea{min-height:48px}.stw-btn,.stw-input,.stw-select,.stw-textarea{min-height:44px}.stw-msg{max-width:90%}}',
      '@media (min-width:900px){.stw-list{max-width:760px;width:100%;align-self:center}}',
      // 0.4.1：手机分辨率适配（<=600px / <=420px）。窄屏下标签栏横向滚动、汇总表转卡片、
      // 弹层与输入框适配软键盘与安全区，长中文/链接不再横向溢出。
      '@media (max-width:600px){'
        + '.stw-header-area{padding:6px 10px;max-height:34vh}'
        + '.stw-summary{padding:12px 10px;gap:12px}'
        + '.stw-settings-page,.stw-more-page{padding:12px 10px}'
        + '.stw-detail-body{padding:10px 10px 12px;gap:10px}'
        + '.stw-detail-head{padding:8px 10px}'
        + '.stw-work-head{padding:8px 10px 6px}'
        + '.stw-composer{padding:8px 10px calc(10px + env(safe-area-inset-bottom,0px))}'
        + '.stw-composer-input{max-height:40vh}'
        + '.stw-side{max-height:30vh}'
        + '.stw-side-item{width:170px}'
        + '.stw-tabs{flex-wrap:nowrap;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch}'
        + '.stw-tabs-left,.stw-tabs-right{flex-wrap:nowrap;flex:0 0 auto}'
        + '.stw-tabs-right{margin-left:0}'
        + '.stw-tab{flex:0 0 auto;white-space:nowrap;padding:6px 10px;font-size:13px}'
        + '.stw-summary-hero{gap:8px}'
        + '.stw-summary-hero .stw-btn{flex:1 1 auto}'
        + '.stw-outline-section{padding:10px 12px}'
        + '.stw-outline-body{font-size:15px;line-height:1.85}'
        + '.stw-msg,.stw-msg-row-user .stw-msg{max-width:92%}'
        + '.stw-msg-assistant{max-width:100%}'
        + '.stw-input,.stw-select,.stw-textarea,.stw-composer-input{font-size:16px}'
        + '.stw-overlay{align-items:flex-start;padding:10px}'
        + '.stw-dialog{width:100%;max-height:calc(100vh - 20px);max-height:calc(100dvh - 20px);padding:14px}'
        + '.stw-table-wrap{overflow-x:visible}'
        + '.stw-summary-table{min-width:0;width:100%;font-size:13px}'
        + '.stw-summary-table thead{display:none}'
        + '.stw-summary-table,.stw-summary-table tbody,.stw-summary-table tr,.stw-summary-table td{display:block;width:100%}'
        + '.stw-summary-table tr{margin:0 0 10px;border:1px solid var(--stw-border);border-radius:12px;overflow:hidden;background:var(--dsw-alias-bg-layer-1)}'
        + '.stw-summary-table td{border:0;border-bottom:1px solid var(--stw-border-soft);min-width:0;max-width:none;padding:6px 10px}'
        + '.stw-summary-table tr td:last-child{border-bottom:0}'
        + '.stw-summary-table .stw-td::before{content:attr(data-label);display:block;margin-bottom:2px;font-size:11.5px;line-height:1.4;font-weight:650;color:var(--dsw-alias-label-secondary)}'
        + '}',
      '@media (max-width:420px){'
        + '.stw-summary{padding:10px 8px}'
        + '.stw-side{max-height:26vh}'
        + '.stw-side-item{width:150px}'
        + '.stw-tab{padding:6px 8px;font-size:12.5px}'
        + '.stw-avatar-lg{width:44px;height:44px;font-size:22px}'
        + '.stw-msg-row{gap:6px}'
        + '}',
      ".stw-page{--stw-ink:var(--dsw-alias-brand-primary,#3366db);--stw-wash:color-mix(in srgb,var(--stw-ink) 8%,transparent);--stw-elevation:0 3px 12px rgba(23,43,78,.06)}",
      ".stw-page .stw-work-head{background:linear-gradient(112deg,var(--stw-wash),transparent 72%)}",
      ".stw-page .stw-tab-active{background:var(--stw-wash);border-radius:10px 10px 0 0}",
      ".stw-page .stw-btn-primary{box-shadow:0 3px 10px color-mix(in srgb,var(--stw-ink) 18%,transparent)}",
      ".stw-page .stw-card,.stw-page .stw-side-item-active{border-color:var(--stw-border-soft);box-shadow:var(--stw-elevation);border-radius:14px}",
      ".stw-page .stw-side-item-active{box-shadow:inset 3px 0 var(--stw-ink);background:var(--stw-wash)}",
      ".stw-page .stw-msg-user{background:linear-gradient(135deg,var(--stw-active),var(--stw-wash));border-radius:18px 18px 5px 18px;padding:10px 15px}",
      ".stw-page .stw-msg-assistant{line-height:1.78;border:1px solid var(--stw-border-soft);border-radius:5px 18px 18px 18px;background:var(--dsw-alias-bg-layer-1);padding:12px 16px;box-shadow:var(--stw-elevation);max-width:100%}",
      ".stw-page .stw-msg-body{font-size:14px;line-height:1.78;letter-spacing:.01em}",
      ".stw-page .stw-msg-body>:first-child{margin-top:0}.stw-page .stw-msg-body>:last-child{margin-bottom:0}",
      ".stw-page .stw-detail-body{background:linear-gradient(180deg,var(--stw-wash),transparent 180px);scrollbar-gutter:stable}",
      ".stw-page .stw-composer textarea{border-radius:14px;border:1px solid var(--stw-border-soft);padding:12px 14px;line-height:1.6}",
      ".stw-page .stw-composer textarea:focus{outline:2px solid var(--stw-ink);outline-offset:1px}",
      "@media(max-width:600px){.stw-page .stw-msg-assistant{padding:9px 11px}.stw-page .stw-msg-row-user .stw-msg{max-width:94%}}",
      ".stw-generation-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,210px),1fr));gap:10px}",
      ".stw-generation-row{display:grid;gap:10px;min-width:0;padding:12px;background:var(--stw-wash);border-radius:12px}",
      ".stw-generation-row .stw-select{width:100%;min-width:0;max-width:100%}.stw-generation-row label{cursor:pointer;font-size:12px}.stw-generation-row input{accent-color:var(--stw-ink)}",
      ".stw-meter{font-size:12px;line-height:1.65;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}",
      ".stw-meter summary{cursor:pointer;color:var(--stw-ink);width:fit-content}",
      ".stw-meter-line{display:grid;gap:6px;padding:12px;border-radius:12px;background:var(--stw-wash);margin-top:6px}",
      ".stw-meter-line .stw-input{width:82px;padding:4px 6px}",
      ".stw-page .stw-plan:not([hidden]){overflow:auto;overscroll-behavior:contain;display:block;padding:16px 16px calc(24px + env(safe-area-inset-bottom))}",
      ".stw-plan-inner{max-width:940px;margin:auto;display:grid;grid-template-columns:minmax(0,1fr);gap:18px}",
      ".stw-plan-compose{display:grid;gap:12px;padding:16px;background:linear-gradient(125deg,var(--stw-wash),transparent);border:1px solid var(--stw-border-soft);border-radius:18px;box-shadow:var(--stw-elevation)}",
      ".stw-plan-compose .stw-textarea{width:100%;resize:vertical;min-height:80px;max-height:30vh}",
      ".stw-plan-compose .stw-input{flex:1 1 190px;max-width:100%;min-width:0}",
      ".stw-plan-mode{display:flex;gap:4px;border-radius:13px;padding:4px;background:var(--stw-skeleton);width:fit-content;max-width:100%}",
      ".stw-plan-mode button{border:0;background:transparent;font-weight:600}",
      ".stw-plan-mode button[aria-pressed=true]{background:var(--dsw-alias-bg-base);color:var(--stw-ink);box-shadow:var(--stw-elevation)}",
      ".stw-job{position:relative;margin-left:7px;padding:0 0 18px 19px;border-left:2px solid var(--stw-border-soft);overflow-wrap:anywhere}",
      ".stw-job:before{content:\"\";position:absolute;left:-6px;top:13px;width:10px;height:10px;background:var(--stw-ink);border-radius:50%;box-shadow:0 0 0 4px var(--stw-wash)}",
      ".stw-job[data-status=running]:before,.stw-job[data-status=done]:before{background:#15987c}",
      ".stw-job[data-status=failed]:before,.stw-job[data-status=unknown]:before{background:#dd8224}",
      ".stw-job time{font-size:13px;font-variant-numeric:tabular-nums;color:var(--stw-tertiary)}",
      ".stw-job-body{padding:12px 14px;border-radius:14px;border:1px solid var(--stw-border-soft);display:grid;grid-template-columns:minmax(0,1fr);gap:9px;box-shadow:var(--stw-elevation)}",
      ".stw-job-note{white-space:pre-wrap;font-size:13px;line-height:1.8;background:var(--stw-skeleton);border-radius:10px;padding:10px}",
      ".stw-job-state{border-radius:20px;padding:3px 10px;background:var(--stw-wash);font-size:12px;font-weight:600}",
      "@keyframes stw-enter{from{opacity:0;transform:translateY(5px)}to{opacity:1;transform:none}}",
      "@keyframes stw-pulse{50%{box-shadow:0 0 0 7px rgba(21,152,124,.17)}}",
      "@media(prefers-reduced-motion:no-preference){",
      ".stw-page .stw-tabpanel:not([hidden]),.stw-page .stw-msg-row,.stw-page .stw-job-body,.stw-page .stw-note{animation:stw-enter .22s ease-out}",
      ".stw-page :is(.stw-card,.stw-btn,.stw-tab,.stw-side-item){transition:background-color .18s,transform .18s,box-shadow .18s}",
      ".stw-page .stw-btn:active:not(:disabled){transform:scale(.97)}",
      ".stw-job[data-status=running]:before{animation:stw-pulse 1.6s ease-in-out infinite}}",
      "@media(hover:hover) and (prefers-reduced-motion:no-preference){.stw-page :is(.stw-card,.stw-btn:not(:disabled)):hover{transform:translateY(-1px);box-shadow:var(--stw-elevation)}}",
      "@media(max-width:640px){",
      ".stw-page .stw-plan:not([hidden]){padding:10px 10px calc(20px + env(safe-area-inset-bottom))}",
      ".stw-page .stw-tab{min-height:42px;padding-inline:7px}",
      ".stw-plan-compose{padding:12px;gap:10px}",
      ".stw-page .stw-plan :is(.stw-input,.stw-textarea){font-size:16px;flex-basis:100%}",
      ".stw-plan .stw-btn{min-height:44px}",
      ".stw-job{padding-left:13px}.stw-job-body{padding:10px}",
      ".stw-plan-mode{width:100%}.stw-plan-mode button{flex:1}}",
      "\n/* Canonical Cruise skin. Variables are defined only at Steward UI roots, never on the surrounding DSH document. */\n.stw-page,.stw-actions{color-scheme:light dark;--stw-cr-bg:light-dark(#f4f5fb,#14161e);--stw-cr-surface:light-dark(#fff,#202430);--stw-cr-ink:light-dark(#202744,#ecedff);--stw-cr-muted:light-dark(#4b536d,#b6b9cd);--stw-cr-line:light-dark(#c8cce2,#414459);--stw-cr-accent:light-dark(#4759ba,#b9c4ff);--stw-cr-tint:light-dark(#e6e9fb,#30354b);--stw-cr-soft:light-dark(#f0f1fa,#181b27);--stw-cr-amber:light-dark(#844718,#ffd486);--stw-cr-amber-bg:light-dark(#fff0d1,#4a352b);--dsw-alias-bg-base:var(--stw-cr-bg);--dsw-alias-bg-layer-1:var(--stw-cr-surface);--dsw-alias-bg-layer-2:var(--stw-cr-soft);--dsw-alias-label-primary:var(--stw-cr-ink);--dsw-alias-label-secondary:var(--stw-cr-muted);--dsw-alias-label-tertiary:var(--stw-cr-muted);--dsw-alias-border-l1:var(--stw-cr-line);--dsw-alias-border-l2:var(--stw-cr-line);--dsw-alias-brand-primary:var(--stw-cr-accent);--stw-border:var(--stw-cr-line);--stw-border-soft:var(--stw-cr-line);--stw-tertiary:var(--stw-cr-muted);--stw-ink:var(--stw-cr-ink);--stw-wash:var(--stw-cr-tint);--stw-hover:var(--stw-cr-tint);--stw-active:var(--stw-cr-tint)}\nhtml[data-ds-theme=dark] :is(.stw-page,.stw-actions){color-scheme:dark}\nhtml[data-ds-theme=light] :is(.stw-page,.stw-actions){color-scheme:light}\n.stw-page :is(.stw-work-head,.stw-side-head,.stw-composer){background:var(--stw-cr-surface)}\n.stw-page :is(.stw-main,.stw-tabpanel,.stw-side-list){background:var(--stw-cr-bg)}\n.stw-page :is(.stw-side-list>.stw-tag-section,.stw-summary-hero,.stw-summary-block,.stw-summary-outline-block,.stw-plan-compose){background:var(--stw-cr-surface);border:1px solid var(--stw-cr-line);border-radius:10px}\n.stw-page .stw-summary-hero{padding:10px;box-shadow:inset 3px 0 var(--stw-cr-accent)}\n.stw-page .stw-summary .stw-summary-block,.stw-page .stw-summary .stw-summary-outline-block{padding:10px}\n.stw-page :is(.stw-side-item-active,.stw-tab-active,.stw-plan-mode button[aria-pressed=true]){color:var(--stw-cr-accent);background:var(--stw-cr-tint)}\n.stw-page .stw-side-item-active{box-shadow:inset 3px 0 var(--stw-cr-accent)}\n.stw-page .stw-tabs .stw-tab-active{box-shadow:inset 0 -2px 0 var(--stw-cr-accent);border-radius:7px}\n.stw-page :is(.stw-chat-block,.stw-plan-inner,.stw-tabpanel,.stw-dialog){min-width:0;overflow-wrap:anywhere}\n.stw-page .stw-chat-block .stw-section{background:var(--stw-cr-surface)}\n.stw-page .stw-msg{overflow-wrap:anywhere;min-width:0}\n.stw-page .stw-overlay{padding:clamp(7px,2.5vw,18px);background:light-dark(#252a4170,#090a12b0)}\n.stw-page .stw-dialog{max-width:100%;max-height:min(88dvh,900px);overscroll-behavior:contain;background:var(--stw-cr-surface);border-color:var(--stw-cr-line);box-shadow:0 14px 44px #0809155f}\n.stw-page :is(.stw-note,.stw-notice-info,.stw-banner:not(.stw-banner-warn)){border-color:var(--stw-cr-line);background:var(--stw-cr-surface)}\n.stw-page :is(button,input,select,textarea,summary):focus-visible,.stw-actions :is(button,summary):focus-visible{outline:2px solid var(--stw-cr-accent);outline-offset:-2px}\n@container steward-panel (max-width:670px){\n  .stw-page .stw-tabs{display:grid;grid-template-columns:minmax(0,1fr);gap:3px;overflow:visible}\n  .stw-page :is(.stw-tabs-left,.stw-tabs-right){display:flex;flex-wrap:wrap;margin:0}\n  .stw-page .stw-tabs>.stw-space{display:none}\n  .stw-page .stw-tab{flex:1 1 auto;min-width:0;min-height:36px;text-wrap:wrap}\n  .stw-page .stw-summary-table{min-width:0;width:100%;table-layout:fixed}\n  .stw-page .stw-summary-table :is(td,th){min-width:0;max-width:none;overflow-wrap:anywhere}\n}\n@media(prefers-reduced-motion:reduce){.stw-page :is(.stw-card,.stw-btn,.stw-tab,.stw-side-item){transition:none}}\n",
    ].join('\n');

    // ───────────────────────────── 小工具 ─────────────────────────────

    function fmt(template, vars) {
      return String(template).replace(/\{(\w+)\}/g, (match, name) => (
        vars && Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
      ));
    }

    function errorMessage(err) {
      if (err === null || err === undefined) return 'unknown error';
      if (typeof err === 'string') return err;
      const message = err.message ? String(err.message) : '';
      const code = err.code ? String(err.code) : '';
      if (message && code && message.indexOf(code) === -1) return message + '（' + code + '）';
      return message || code || String(err);
    }

    function errorFromPayload(error) {
      const source = error && typeof error === 'object' ? error : {};
      const out = new Error(source.message || source.code || '请求失败');
      if (source.code) out.code = source.code;
      if (source.status !== undefined) out.status = source.status;
      if (source.details && typeof source.details === 'object') out.details = source.details;
      return out;
    }

    /** 诊断文本：阶段 + 错误码 + 底层信息 + 时间（US-001 复制诊断信息用）。 */
    function formatDiagnostic(err) {
      const code = err && err.code ? String(err.code) : '';
      const stage = err && err.details && err.details.stage ? String(err.details.stage) : '';
      const message = err && err.message ? String(err.message) : String(err || '');
      return [
        'time: ' + new Date().toISOString(),
        stage ? 'stage: ' + stage : '',
        code ? 'code: ' + code : '',
        'message: ' + message,
      ].filter(Boolean).join('\n');
    }

    // Owner-only factual task records. Keep this component out of the turn/session loops.
    // A status read never gates opening the conversation or sending another message.
    function orchestrationView(raw) {
      if (!raw || typeof raw.enabled !== 'boolean' || typeof raw.supported !== 'boolean' || !Array.isArray(raw.jobs)) throw Error('Invalid orchestration snapshot');
      const str = (v,n) => typeof v === 'string' ? v.slice(0,n) : '';
      const tick = v => Number.isSafeInteger(v) && v >= 0 ? v : 0;
      const byId = new Map();
      for (const job of raw.jobs) {
        if (!job || typeof job.id !== 'string' || !job.id || job.id.length > 200) continue;
        const row = {id:job.id, version:tick(job.version), updatedAt:tick(job.updatedAt), label:str(job.label,200), detail:str(job.detail,700)};
        const old = byId.get(row.id);
        if (!old || row.version > old.version || (row.version === old.version && row.updatedAt > old.updatedAt)) byId.set(row.id,row);
      }
      return {enabled:raw.enabled, supported:raw.supported, reason:str(raw.reason,420), latestReceipt:str(raw.latestReceipt,700), receiptUpdatedAt:tick(raw.receiptUpdatedAt),
        jobs:[...byId.values()].sort((a,b)=>b.updatedAt-a.updatedAt || a.id.localeCompare(b.id)).slice(0,25)};
    }
    function localOrchestrationOwner(access) {
      return access?.mode==='owner' && access.readOnly===false && !globalThis.__DSH_LIVESHARE_VIEWER__;
    }
    // The weekly log mounts on demand; normal polling, summary, and chat do not load its contents.
    const WEEK_GROUPS={progress:'推进',blocked:'阻塞',next:'下一步'};
    const worklogOpId=()=>globalThis.crypto?.randomUUID?.() || 'wl-'+Date.now()+'-'+Math.random().toString(36).slice(2);
    const weekOffset=(date,weeks)=>new Date(Date.parse(date+'T00:00:00Z')+weeks*604800000).toISOString().slice(0,10);
    function WeeklyWorklog({access,sid,active=true,initialWeek,initialNonce}) {
      const allowed=localOrchestrationOwner(access);
      const [week,setWeek]=React.useState(null),[loading,setLoading]=React.useState(true),[busy,setBusy]=React.useState(false);
      const [notice,setNotice]=React.useState(null),[editor,setEditor]=React.useState(null),[assistant,setAssistant]=React.useState(null);
      const [proposal,setProposal]=React.useState(null),[zone,setZone]=React.useState(''),[zoneOpen,setZoneOpen]=React.useState(false);
      const mounted=React.useRef(false), flight=React.useRef(null), readSequence=React.useRef(0), focus=React.useRef(null);
      const opener=React.useRef(null), seenKey=React.useRef(null), diffHeading=React.useRef(null);
      const status=(text,error=false)=>setNotice({text,error});
      const keep=(e)=>{if(mounted.current)status(e?.message||'请求失败，请重试。',true);};
      const inspect=async (id,choose,guard=()=>true)=>{
        if(!id)return;
        try{
          const item=await timedRead('worklog.inspect',{id},4200);
          if(mounted.current&&guard())choose(item);
        }catch(e){if(mounted.current&&guard())choose({id,state:'failed',message:e?.message||'无法读取该提案。可以稍后刷新。'});}
      };
      async function load(key,{silent=false}={}){
        if(!allowed||globalThis.__DSH_LIVESHARE_VIEWER__)return;
        const seq=++readSequence.current, current=()=>mounted.current&&seq===readSequence.current;
        if(!silent)setLoading(true);
        try{
          const w=await timedRead('worklog.get',key?{key}:{},5500);
          if(!current())return;
          setWeek(w);setZone(w.settingZone);
          if(w.proposal)void inspect(w.proposal,setProposal,current);
          else setProposal(p=>p?.key===w.key&&['applied','rejected','stale','failed'].includes(p.state)?p:null);
        }catch(e){if(current())keep(e);}
        finally{if(current())setLoading(false);}
      }
      React.useEffect(()=>{
        mounted.current=true;
        return ()=>{mounted.current=false;readSequence.current++;};
      },[]);
      React.useEffect(()=>{
        if(!allowed||!active)return;
        const jump=initialNonce&&initialNonce!==seenKey.current;
        if(jump)seenKey.current=initialNonce;
        if(jump&&(editor||assistant)&&initialWeek&&week?.key!==initialWeek){
          status('另一周有新请求。这里仍保留你的草稿，请先处理后再切换。');return;
        }
        void load(jump?initialWeek:week?.key);
      },[allowed,active,initialNonce]);
      const draftId=proposal?.state==='drafting'?proposal.id:null;
      React.useEffect(()=>{
        if(!draftId||!active||!allowed)return;
        let cancelled=false,timer;
        const check=async()=>{
          if(!globalThis.document?.hidden)await inspect(draftId,p=>setProposal(old=>old?.id===draftId&&old.state==='drafting'?{...old,...p}:old),
            ()=>!cancelled&&!globalThis.document?.hidden);
          if(!cancelled)timer=setTimeout(check,1150);
        };
        timer=setTimeout(check,450);
        return ()=>{cancelled=true;clearTimeout(timer);};
      },[draftId,active,allowed]);
      React.useEffect(()=>{
        if(active&&(editor?.kind||assistant))focus.current?.focus();
      },[editor?.kind,editor?.id,Boolean(assistant),active]);
      React.useEffect(()=>{
        if(active&&allowed&&proposal?.state==='pending'&&week?.key===proposal.key&&diffHeading.current){
          diffHeading.current.focus({preventScroll:true});diffHeading.current.scrollIntoView({block:'nearest'});
        }
      },[active,allowed,proposal?.id,proposal?.state,week?.key]);
      if(!allowed)return null;
      const start=()=>{if(flight.current||loading)return false;flight.current={};setBusy(true);return true;};
      const end=()=>{flight.current=null;if(mounted.current)setBusy(false);};
      const restoreFocus=()=>{const el=opener.current;setTimeout(()=>{if(el?.isConnected)el.focus();else globalThis.document?.querySelector('[data-stw-week-new]')?.focus();},0);};
      const begin=(e,item,remove=false)=>{
        opener.current=e.currentTarget;
        setEditor({kind:remove?'delete':item?'edit':'add',id:item?.id,text:item?.text??'',section:item?.section??'progress',rev:week.revision,key:week.key,zone:week.zone,operationId:worklogOpId()});
        setNotice(null);
      };
      const enterModel=(e,item)=>{
        opener.current=e.currentTarget;setAssistant({id:item?.id,text:'',requestId:worklogOpId()});setNotice(null);
      };
      const changed=patch=>setEditor(e=>({...e,...patch,operationId:worklogOpId()}));
      const save=async()=>{
        if(!editor||editor.stale||!start())return;
        const draft=editor;
        try{
          const {kind,id,section,text}=draft;
          const out=await timedRead('worklog.edit',{key:draft.key,baseRev:draft.rev,expectedZone:draft.zone,operationId:draft.operationId,change:{kind,id,section,text}},8000);
          if(mounted.current){setEditor(null);await load(draft.key,{silent:true});status(out.replayed?'已找回原保存回执，没有重复修改。':kind==='delete'?'已删除。可以撤销这次操作。':'已保存。');restoreFocus();}
        }catch(e){
          if(mounted.current&&e?.details?.latest?.key===draft.key){
            setWeek(w=>({...w,...e.details.latest}));setEditor(cur=>cur?.operationId===draft.operationId?{...cur,stale:true}:cur);
          }
          keep(e);
        }finally{end();}
      };
      const undo=async()=>{
        if(!week?.undoId||!start())return;
        try{
          const out=await timedRead('worklog.undo',{key:week.key,baseRev:week.revision,expectedZone:week.zone,
            operationId:'undo:'+week.undoId+':'+week.revision,changeId:week.undoId},8000);
          if(mounted.current){await load(week.key,{silent:true});status(out.replayed?'已找回撤销回执，没有再次撤销。':'已撤销上一笔改动。');}
        }catch(e){keep(e);if(e?.details?.latest)setWeek(w=>({...w,...e.details.latest}));}
        finally{end();}
      };
      const suggest=async()=>{
        if(!assistant?.text.trim()||!start())return;
        try{
          const item=await timedRead('worklog.propose',{key:week.key,instruction:assistant.text,requestId:assistant.requestId,
            ...(assistant.id?{entryIds:[assistant.id]}:{})},6500);
          if(mounted.current){setProposal(item);status(item.state==='pending'?item.message:'已开始拟稿，原记录未改。可以回到对话继续聊。');}
        }catch(e){
          if(mounted.current){const matches=e?.details?.matches;status((e?.message||'没能发起提案。')+
            (matches?.length?'\n'+matches.map((x,i)=>(i+1)+'. '+WEEK_GROUPS[x.section]+'：'+x.excerpt).join('\n'):''),true);}
        }finally{end();}
      };
      const decide=async yes=>{
        if(proposal?.state!=='pending'||!start())return;
        try{
          const r=await timedRead(yes?'worklog.apply':'worklog.reject',{id:proposal.id},8000);
          if(mounted.current){setProposal(r);setAssistant(null);await load(week.key,{silent:true});status(r.replayed?'提案已处理，没有重复执行。':r.message);restoreFocus();}
        }catch(e){
          if(mounted.current&&['steward/worklog-conflict','steward/worklog-expired','steward/worklog-scope','steward/worklog-decided'].includes(e?.code)){
            setProposal(p=>({...p,state:'stale',diff:null}));setAssistant(p=>p?{...p,requestId:worklogOpId()}:p);
            await load(week.key,{silent:true});
          }
          keep(e);
        }finally{end();}
      };
      const applyZone=async()=>{
        if(!start())return;
        try{
          await timedRead('worklog.zone',{zone},8000);
          if(mounted.current){setZoneOpen(false);await load(week?.key,{silent:true});status('工作时区已保存，不改变历史周归属。');}
        }catch(e){keep(e);}
        finally{end();}
      };
      const copy=async()=>{
        try{
          const lines=[week.key+' 至 '+week.end+' · '+week.zone];
          for(const [id,label] of Object.entries(WEEK_GROUPS)){
            const rs=week.entries.filter(x=>x.section===id);if(rs.length)lines.push('\n'+label,...rs.map(r=>'- '+r.text));
          }
          await globalThis.navigator.clipboard.writeText(lines.join('\n'));
          status('已复制这周的原记录，不含修订历史。');
        }catch{status('未复制。可以直接选中文本复制。',true);}
      };
      const blocked=busy||loading, dirty=!!(editor||assistant), open=!!week;
      const nav=key=>{if(blocked||dirty)return;setNotice(null);void load(key);};
      const button=(label,onClick,{off=false,tone='',...attrs}={})=>h('button',{type:'button',onClick,disabled:off,
        className:'stw-btn'+(tone?' stw-btn-'+tone:''),...attrs},label);
      const body=(value,empty)=>value?h(React.Fragment,null,h('strong',null,WEEK_GROUPS[value.section]),h('p',null,value.text)):h('p',null,empty);
      const original=editor?.id?week?.entries.find(x=>x.id===editor.id):null;
      const pending=proposal?.state==='pending';
      const working=proposal?.state==='drafting';
      return h('section',{className:'stw-week stw-cruise-page','aria-label':'本周工作'},
        h('header',{className:'stw-cruise-head'},h('small',{className:'stw-cruise-kicker'},'WORK LOG / 私有记录'),
          h('h3',null,'本周工作'),h('p',null,'你手写，或明确请管家代改。不自动汇总，不触发任务。')),
        h('div',{className:'stw-week-status','aria-live':'polite','aria-atomic':'true'},
          loading?'正在加载周记录…':notice?h('span',{role:notice.error?'alert':undefined},notice.text):null),
        open?h(React.Fragment,null,
          h('div',{className:'stw-week-box'},
            h('div',{className:'stw-week-row'},h('strong',null,week.key+' 至 '+week.end),
              h('span',{className:'stw-week-tag'},week.key===week.current?'本周':'历史周'),
              h('small',null,week.zone+' · 版本 '+week.revision)),
            h('div',{className:'stw-week-row'},
              button('上周',()=>nav(weekOffset(week.key,-1)),{off:blocked||dirty||week.key<='1900-01-01'}),
              button('本周',()=>nav(),{off:blocked||dirty||week.key===week.current}),
              button('下周',()=>nav(weekOffset(week.key,1)),{off:blocked||dirty||week.key>=week.current}),
              button('刷新',()=>void load(week.key),{off:blocked||dirty})),
            h('div',{className:'stw-week-row'},
              button('＋ 亲自记',e=>begin(e,null),{off:blocked||dirty,tone:'primary','data-stw-week-new':true}),
              button('请管家代改',e=>enterModel(e,null),{off:blocked||dirty||working||pending||!sid}),
              button('撤销上一笔',()=>void undo(),{off:blocked||dirty||!week.undoId}),
              button('复制记录',()=>void copy(),{off:blocked||!week.entries.length}),
              button('工作时区',()=>setZoneOpen(p=>!p),{off:blocked||dirty,'aria-expanded':zoneOpen})),
            zoneOpen?h('form',{className:'stw-week-row',onSubmit:e=>{e.preventDefault();void applyZone();}},
              h('input',{className:'stw-input',value:zone,onChange:e=>setZone(e.target.value),maxLength:100,'aria-label':'工作时区'}),
              h('button',{className:'stw-btn stw-btn-primary',type:'submit',disabled:blocked||!zone.trim()},'保存时区'),
              h('small',null,'例如 Asia/Shanghai。改变新周切换时间，不移动旧记录。')):null,
            dirty?h('small',null,'切换周次前请先处理当前草稿。'):null),
          editor?h('form',{className:'stw-week-box',onSubmit:e=>{e.preventDefault();void save();},'aria-label':'手写工作记录'},
            h('strong',null,editor.kind==='delete'?'确认删除':editor.kind==='edit'?'编辑原记录':'添加一条记录'),
            editor.stale?h('div',{className:'stw-week-diff'},
              h('div',null,h('strong',null,'最新内容'),body(original,'此条已被删')),
              h('div',null,h('strong',null,'保留的草稿'),h('p',null,editor.text)),
              button('按最新版本重审',()=>changed({rev:week.revision,zone:week.zone,stale:false}),{off:!original&&editor.kind!=='add'})):null,
            editor.kind==='delete'?h('p',{className:'stw-week-text'},original?.text??editor.text):h(React.Fragment,null,
              h('label',null,'所属分类',h('select',{className:'stw-select',value:editor.section,disabled:blocked,
                onChange:e=>changed({section:e.target.value})},Object.entries(WEEK_GROUPS).map(([id,label])=>h('option',{value:id,key:id},label)))),
              h('label',null,'工作正文',h('textarea',{className:'stw-textarea',ref:focus,rows:4,value:editor.text,maxLength:4000,disabled:blocked,
                onChange:e=>changed({text:e.target.value}),placeholder:'记录已经做的事、卡点或下一步。'})),
              h('small',null,Array.from(editor.text).length+' / 2000 字')),
            h('div',{className:'stw-week-row'},
              h('button',{className:'stw-btn '+(editor.kind==='delete'?'stw-btn-warn':'stw-btn-primary'),type:'submit',
                ref:editor.kind==='delete'?focus:null,disabled:blocked||editor.stale||
                  (editor.kind!=='delete'&&(!editor.text.trim()||Array.from(editor.text).length>2000))},editor.kind==='delete'?'确认删除':'保存记录'),
              button('取消手写',()=>{setEditor(null);setNotice(null);restoreFocus();},{off:blocked}))):null,
          assistant&&!pending?h('form',{className:'stw-week-box',onSubmit:e=>{e.preventDefault();void suggest();},'aria-label':'请管家代改'},
            h('strong',null,'让管家拟出差异'),
            h('small',null,'只会把下方指令和明确选中的条目交给当前管家模型；不读完整聊天、其他周或本机文件。'),
            assistant.id?body(week.entries.find(x=>x.id===assistant.id),'原条目已不在本周'):null,
            h('label',null,'代改指令',h('textarea',{className:'stw-textarea',ref:focus,rows:3,value:assistant.text,maxLength:2600,disabled:blocked||working||pending,
              placeholder:'帮我加一条：已完成 3 轮回归。需照原文写时，在单独一行写「正文逐字记录：」，下一行贴正文。',
              onChange:e=>setAssistant(p=>({...p,text:e.target.value,requestId:worklogOpId()}))})),
            h('div',{className:'stw-week-row'},
              h('button',{className:'stw-btn stw-btn-primary',type:'submit',disabled:blocked||working||pending||!assistant.text.trim()},'生成差异'),
              button('收起草稿',()=>{setAssistant(null);restoreFocus();},{off:blocked}))):null,
          proposal&&proposal.key===week.key?h('section',{className:'stw-week-box','aria-label':'管家代改差异'},
            h('strong',pending?{tabIndex:-1,ref:diffHeading}:null,'管家代改 · '+(working?'正在拟稿':pending?'等待确认':proposal.state==='applied'?'已写入':proposal.state==='rejected'?'已放弃':'请重新检查')),
            working?h('small',null,'等待管家返回。尚未修改原记录。'):proposal.message?h('p',null,proposal.message):null,
            pending?h(React.Fragment,null,h('small',null,'基于版本 '+proposal.baseRev+'。记录有变化时旧差异不会覆盖。'),
              proposal.diff.map((x,i)=>h('div',{className:'stw-week-diff',key:x.id||i},
                h('div',null,h('small',null,'改前'),h('div',null,body(x.before,'无（拟新增）'))),
                h('div',null,h('small',null,'改后'),h('div',null,body(x.after,'移除此条记录'))))),
              h('div',{className:'stw-week-row'},
                button('确认写入',()=>void decide(true),{tone:'primary',off:blocked||!!editor}),
                button('放弃提案',()=>void decide(false),{off:blocked}))):null):null,
          h('div',{className:'stw-week-groups'},Object.entries(WEEK_GROUPS).map(([id,label])=>{
            const entries=week.entries.filter(x=>x.section===id);
            return h('section',{key:id,className:'stw-week-box','aria-label':label},
              h('div',{className:'stw-week-row'},h('strong',null,label),h('span',{className:'stw-week-tag'},entries.length)),
              entries.length? entries.map((r,i)=>h('article',{className:'stw-week-item',key:r.id},
                h('p',{className:'stw-week-text'},r.text),
                h('div',{className:'stw-week-row'},h('small',null,(r.by==='assistant'?'总管家代改（已确认）':'本人编辑')+
                  ' · '+new Date(r.updatedAt).toLocaleString('zh-CN',{timeZone:week.zone,hour12:false,month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'})),
                  button('编辑',e=>begin(e,r),{off:blocked||dirty,'aria-label':'编辑'+label+'第'+(i+1)+'条'}),
                  button('删除',e=>begin(e,r,true),{off:blocked||dirty,'aria-label':'删除'+label+'第'+(i+1)+'条'}),
                  button('请管家改',e=>enterModel(e,r),{off:blocked||dirty||working||pending||!sid,'aria-label':'请管家改'+label+'第'+(i+1)+'条'})))):
                h('small',null,'暂无记录。'));
          })),
          week.history?.length?h('details',{className:'stw-week-box'},h('summary',null,'最近修改 · '+week.history.length),
            h('ol',null,week.history.map(r=>h('li',{key:r.id},'版本 '+r.revision+' · '+(r.kind==='undo'?'撤销':r.kind==='proposal'?'确认代改':'手写')+
              ' · '+(r.channel==='dm'?'飞书本人私聊':'本机面板')+' · '+r.count+' 条 · '+new Date(r.at).toLocaleString('zh-CN',{timeZone:week.zone}))))):null
        ):!loading?button('重试读取',()=>void load(initialWeek)):null);
    }

    function OwnerOrchestration({sid,access,compact,t}) {
      const [view,setView]=React.useState(null), [working,setWorking]=React.useState(false), [note,setNote]=React.useState('');
      const active=React.useRef(false), flight=React.useRef(null), controller=React.useRef(null);
      const allowed=!!sid && localOrchestrationOwner(access);
      const request=async (action='get',enabled) => {
        if (!active.current || !allowed || globalThis.__DSH_LIVESHARE_VIEWER__ || flight.current) return;
        const ac=new AbortController(), ticket={};
        flight.current=ticket; controller.current=ac; setWorking(true);
        let timer;
        try {
          const reply=await Promise.race([call('supervisor.orchestration',action==='get'?{action}:{action,enabled},ac.signal),
            new Promise((_,reject)=>{timer=setTimeout(()=>{ac.abort();reject(Error('timeout'));},action==='get'?4500:9000);})]);
          if(active.current && flight.current===ticket) {setView(orchestrationView(reply));setNote('');}
        } catch {
          if(active.current && flight.current===ticket){setView(null);setNote(t(action==='configure'?'orchWriteError':'orchReadError'));}
        } finally {
          clearTimeout(timer);
          if(flight.current===ticket){flight.current=null;controller.current=null;if(active.current)setWorking(false);}
        }
      };
      React.useEffect(()=>{
        if (!allowed) return;
        active.current=true;
        const visible=()=>!globalThis.document?.hidden && void request();
        visible();
        const timer=setInterval(visible,10000);
        globalThis.document?.addEventListener?.('visibilitychange',visible);
        return ()=>{active.current=false;clearInterval(timer);globalThis.document?.removeEventListener?.('visibilitychange',visible);
          flight.current=null;controller.current?.abort();controller.current=null;};
      },[sid,allowed,compact]);
      if(!allowed)return null;
      const wrap={minWidth:0,overflowWrap:'anywhere'};
      const recent=view?.jobs[0];
      const receipt=recent?.detail && (!view.latestReceipt || recent.updatedAt>view.receiptUpdatedAt)?recent.detail:(view?.latestReceipt || recent?.detail || '');
      const receiptBody=(value,key)=>h('div',{className:'stw-md',style:wrap},
        ...renderMarkdown(String(value||'').replace('；助手回报：','\n\n**助手回报**\n\n'),key));
      if(compact) return receipt?h('details',{'data-stw-orchestration':'receipt',className:'stw-section',style:wrap},
        h('summary',null,t('orchLatest')),receiptBody(receipt,'latest-receipt')):null;
      return h('section',{'data-stw-orchestration':'settings',style:wrap},
        h('strong',{className:'stw-section-title'},t('orchTitle')),
        h('p',{className:'stw-hint'},t('orchHelp')),
        h('p',{'aria-live':'polite'},note || (view?t(view.enabled?(view.supported?'orchOn':'orchSuspended'):'orchOff'):t('orchLoading'))),
        view?.reason?h('p',{className:'stw-hint'},view.reason):null,
        h('div',{className:'stw-row',style:{flexWrap:'wrap'}},
          h('button',{type:'button',className:'stw-btn',disabled:working,onClick:()=>void request('refresh')},t('orchRefresh')),
          view && (view.enabled || view.supported)?h('button',{type:'button',className:'stw-btn',disabled:working,'aria-pressed':view.enabled,
            onClick:()=>void request('configure',!view.enabled)},t(view.enabled?'orchDisable':'orchEnable')):null),
        view && !view.supported?h('p',{className:'stw-hint'},t('orchUnsupported')):null,
        view && view.jobs.length?h('details',null,h('summary',null,t('orchHistory')+' · '+view.jobs.length),
          h('ul',{style:{paddingInlineStart:'1.25em'}},view.jobs.map(j=>h('li',{key:'job:'+j.id,style:wrap},
            h('strong',null,j.label||j.id),h('small',{className:'stw-hint'},' · '+j.id),receiptBody(j.detail||t('orchNoDetail'),'receipt-'+j.id))))):null);
    }

    function OwnerImages({sid,rows,canSendFeishu}) {
      const [open,setOpen]=React.useState(false),[items,setItems]=React.useState([]),[id,pick]=React.useState('');
      const [uri,setUri]=React.useState(''),[target,setTarget]=React.useState(''),[caption,describe]=React.useState('');
      const [msg,note]=React.useState(''),[busy,working]=React.useState(false);
      const request=(action,more={})=>call('supervisor.images',{action,...more});
      React.useEffect(()=>{
        if(!open)return;
        let live=true;
        const load=()=>request('list').then(v=>{if(live)setItems(v)}).catch(()=>{if(live)note('无法读取图片列表')});
        load();const tick=setInterval(load,8000);return()=>{live=false;clearInterval(tick)};
      },[open,sid]);
      const active=items.find(r=>r.id===id);
      React.useEffect(()=>{
        let live=true;setUri('');
        if(open&&active)request('preview',{id}).then(v=>{if(live&&['image/png','image/jpeg','image/webp'].includes(v.mediaType))setUri('data:'+v.mediaType+';base64,'+v.data)}).catch(()=>{if(live)note('图片已过期或权限已变化')});
        return()=>{live=false};
      },[open,id,!!active,sid]);
      const unique=new Map([[sid,'总管家']]);
      for(const r of (rows||[]).flatMap(x=>[x,...(x.children||[])])){
        if(r?.sessionId&&r.sessionId!==sid)unique.set(r.sessionId,r.display||r.alias||r.title||r.sessionId);
      }
      const task=async fn=>{working(true);note('');try{await fn();setItems(await request('list'))}catch(e){note(e.message||'操作失败')}finally{working(false)}};
      return h('details',{className:'stw-section',onToggle:e=>setOpen(e.currentTarget.open)},
        h('summary',null,'图片 · 收发与转交'),
        open?h('div',null,
          h('p',{className:'stw-hint'},'仅本机所有者。飞书私聊来图会出现在这里。PNG、JPEG、WebP，单张最多 3 MiB，暂存 30 分钟。'),
          h('label',null,'添加图片 ',h('input',{type:'file',accept:'image/png,image/jpeg,image/webp',disabled:busy,onChange:e=>{
            const f=e.target.files?.[0];e.target.value='';if(!f)return;
            void task(async()=>{if(f.size>3145728)throw Error('单张图片最多 3 MiB');
              const data=await new Promise((ok,no)=>{const reader=new FileReader();reader.onload=()=>ok(String(reader.result).split(',')[1]);reader.onerror=()=>no(Error('读取失败'));reader.readAsDataURL(f)});
              const v=await request('upload',{data,mediaType:f.type});pick(v.id);note('图片已添加，尚未发送')});
          }})),
          h('div',null,h('label',null,'暂存图片 ',h('select',{value:id,onChange:e=>{pick(e.target.value);note('')}},h('option',{value:''},'选择图片'),items.map(r=>h('option',{key:r.id,value:r.id},r.source+' · '+r.id.slice(-6)))))),
          uri&&active?h('img',{src:uri,alt:'当前图片预览',style:{display:'block',maxWidth:'100%',maxHeight:'180px',objectFit:'contain'}}):null,
          active?h('div',null,
            h('label',null,'发送到 ',h('select',{value:target,onChange:e=>{setTarget(e.target.value);note('')},disabled:busy},h('option',{value:''},'请选择目标'),[...unique].map(([k,v])=>h('option',{key:k,value:k},v)),canSendFeishu?h('option',{value:'@feishu'},'我的飞书私聊'):null)),
            target!=='@feishu'?h('input',{'aria-label':'图片说明',placeholder:'附带说明（可选）',maxLength:2000,value:caption,onChange:e=>describe(e.target.value)}):null,
            h('button',{type:'button',className:'stw-btn',disabled:busy||!target,onClick:()=>task(async()=>{
              const v=await request('send',{id,target,caption:target==='@feishu'?'':caption});
              note(({accepted:'宿主已接收图片',sent:'飞书已返回消息回执',sending:'正在投递，请勿重复',unknown:'投递结果未知，不会自动重发'})[v.state]||v.state);
            })},'发送图片'),
            h('button',{type:'button',className:'stw-btn',disabled:busy,onClick:()=>task(async()=>{await request('remove',{id});pick('');note('已移除暂存，不影响已经发送的图片')})},'移除暂存')):null,
          msg?h('p',{role:'status'},msg):null):null);
    }

    function normalizeError(err) {
      if (err instanceof Error) return err;
      if (typeof err === 'string') return new Error(err);
      return errorFromPayload(err);
    }

    function unwrapResult(result) {
      if (!result || result.ok !== true) throw errorFromPayload(result && result.error);
      const value = result.value;
      if (value && typeof value === 'object' && value.ok === false) throw errorFromPayload(value.error);
      return value === undefined ? null : value;
    }

    let runtimeCtx = null;

    /**
     * 数据面：桌面/手机共用 Typert Remote `steward/call`。
     * 只有 connection 不可用时才退回 owner-only 的 POST /api/steward。
     */
    // Also bound RPC transports that accept a signal but never settle on abort.
    async function timedRead(op,body,ms){
      const abort=new AbortController();let timer;
      try{return await Promise.race([call(op,body,abort.signal),new Promise((_,reject)=>{
        timer=setTimeout(()=>{abort.abort();reject(new Error('读取超时，保留原有内容，可稍后重试'));},ms);
      })]);}finally{clearTimeout(timer);}
    }
    async function call(op, body, signal) {
      const request = { op, body: body || {} };
      const connection = runtimeCtx && typeof runtimeCtx.get === 'function' ? runtimeCtx.get('connection') : null;
      const rpc = connection && connection.rpc && typeof connection.rpc.call === 'function' ? connection.rpc : null;
      // 旧记录批量归档只使用宿主 owner-only HTTP，不走 viewer 可见的 Typert Remote。
      const ownerMemoArchive=op==='memo' && ['archive.preview','archive','archive.restore'].includes(body?.action);
      const ownerCompletionModel = op === 'settings.generation' && body?.kind === 'completion';
      const ownerPlan = op === 'plan';
      if (rpc && !ownerMemoArchive && !ownerCompletionModel && !ownerPlan && !op.startsWith('worklog.') && op!=='settings.patrol' && op!=='diagnostics' && op!=='owner.ask' && op!=='session.confirm' && op!=='share.qr' && !op.startsWith('supervisor.')) {
        let result;
        try {
          result = await rpc.call('/api', 'steward/call', { args: { request } }, signal);
        } catch (err) {
          throw normalizeError(err);
        }
        return unwrapResult(result);
      }
      let response;
      try {
        response = await fetch(API, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(request),
          ...(signal ? { signal } : {}),
        });
      } catch (err) {
        throw normalizeError(err);
      }
      if (!response || !response.ok) {
        const out = new Error('HTTP ' + (response ? response.status : '?'));
        out.code = 'steward/http';
        if (response) out.status = response.status;
        throw out;
      }
      let payload;
      try {
        payload = await response.json();
      } catch (_err) {
        const out = new Error('响应不是合法的 JSON');
        out.code = 'steward/bad-response';
        throw out;
      }
      return unwrapResult(payload);
    }

    /**
     * 打开 steward 自己的 Remote stream（steward/follow，FR-7 / OQ-2 首选）。
     * 返回 AsyncIterable 或 null（当前连接不可用/未放行时由调用方降级为增量轮询）。
     */
    function openFollowStream(since, signal) {
      const connection = runtimeCtx && typeof runtimeCtx.get === 'function' ? runtimeCtx.get('connection') : null;
      if (!connection) return null;
      const request = { op: 'follow', body: since ? { since } : {} };
      const payload = { args: { request } };
      try {
        if (connection.rpc && typeof connection.rpc.open === 'function') {
          const local = connection.rpc.open('/api', 'steward/follow', payload, signal);
          if (local) return local;
        }
      } catch (_err) { /* 降级 */ }
      try {
        const remote = runtimeCtx && typeof runtimeCtx.get === 'function' ? runtimeCtx.get('remote') : null;
        if (remote && remote.streams && typeof remote.streams.open === 'function') {
          if (typeof remote.streams.start === 'function') remote.streams.start();
          return remote.streams.open('steward/follow', payload, signal, undefined);
        }
      } catch (_err) { /* 降级 */ }
      return null;
    }

    // 0.7.1：统一的行排序 —— 总管家最前，其次置顶，再按状态与最近活动。
    function sortStewardRows(rows, stewardId) {
      const list = Array.isArray(rows) ? rows.slice() : [];
      const rank = (r) => ({ working: 0, 'needs-you': 1, queued: 2 }[r && r.status] ?? 3);
      const isSteward = (r) => (r && stewardId && r.sessionId === stewardId ? 0 : 1);
      const isPinned = (r) => (r && r.pinned === true ? 0 : 1);
      list.sort((a, b) => isSteward(a) - isSteward(b) || isPinned(a) - isPinned(b) || rank(a) - rank(b) || ((b && b.updatedAt) || 0) - ((a && a.updatedAt) || 0));
      return list;
    }

    /**
     * 增量快照合并（FR-7 / T9，不整表 replace）：
     * - 带 rows 的全量快照 → 直接替换；
     * - 带 items/removed 的增量 → 按 sessionId 覆盖/追加、removed 显式删除，未出现的老条目保留；
     * - 同时合并 suggestions / shares / suggestPool / 元信息（只覆盖出现的字段）。
     */
    function mergeSnapshot(prev, value, allowRetain=true) {
      if (!value || typeof value !== 'object') return prev;
      const base = prev && typeof prev === 'object' ? prev : {};
      const rows = Array.isArray(base.rows) ? base.rows.slice() : [];
      // Unread descendants are not removals. Retain visual labels only in the
      // current panel, not action cards, paths, or inferred idle status.
      const keepUnread=(row,old)=>{
        if(!allowRetain||(!row?.childrenPending&&!row?.titlePending))return row;
        const existing=Array.isArray(row.children)?row.children:[];
        const ids=new Set(existing.map(child=>child.sessionId));
        const missing=row.childrenPending?(old?.children||[]).filter(c=>!ids.has(c.sessionId)).map(c=>({
          sessionId:c.sessionId,display:c.display,title:c.title,parentId:null,childMode:'unknown',depth:c.depth,
          status:'unknown',statePending:true,tag:row.tag,agentAvailable:false,
        })):[];
        return {...row,...(row.titlePending&&!row.alias&&old?.title?{title:old.title,display:old.display}:{}),
          ...(row.childrenPending?{children:existing.concat(missing)}:{})};
      };
      if (Array.isArray(value.rows)) {
        const old=new Map(rows.map(row=>[row.sessionId,row]));
        return {...value,rows:sortStewardRows(value.rows.map(row=>keepUnread(row,old.get(row.sessionId))),value.stewardId??base.stewardId)};
      }
      const index = new Map(rows.map((row, i) => [row && row.sessionId, i]));
      for (const item of Array.isArray(value.items) ? value.items : []) {
        if (!item || typeof item !== 'object' || item.sessionId === undefined || item.sessionId === null) continue;
        const at = index.get(item.sessionId);
        if (at === undefined) {
          index.set(item.sessionId, rows.length);
          rows.push(item);
        } else {
          rows[at] = keepUnread(item,rows[at]);
        }
      }
      const removed = new Set(Array.isArray(value.removed) ? value.removed : []);
      const nextRows = removed.size === 0 ? rows : rows.filter((row) => !removed.has(row && row.sessionId));
      // 0.7.1：置顶优先、总管家优先，其次才是状态与最近活动。
      const next = { ...base, ...value, rows: sortStewardRows(nextRows, value.stewardId ?? base.stewardId) };
      delete next.items;
      delete next.removed;
      return next;
    }

    /** 移除当前选中项后自动选中下一条（小决定-1）；没有下一条回空态。 */
    function pickNextSelected(previousRows, removedId, nextRows) {
      const list = Array.isArray(previousRows) ? previousRows : [];
      const rest = Array.isArray(nextRows) ? nextRows : [];
      if (rest.length === 0) return null;
      const oldIndex = list.findIndex((row) => row && row.sessionId === removedId);
      const at = oldIndex >= 0 ? Math.min(oldIndex, rest.length - 1) : 0;
      return rest[at] ? rest[at].sessionId : null;
    }

    /**
     * 当前页面权限（US-009 / US-010 / FR-25）：
     * owner = 本机；viewer = Liveshare viewer 页面（__DSH_LIVESHARE_VIEWER__ 存在），
     * 权限从 /__liveshare/context?shareId=… 的 capabilities.sessionMode 读取（view / write）。
     * 读不到时按只读处理（更安全）。
     */
    async function detectAccess() {
      const target = typeof globalThis !== 'undefined' ? globalThis.__DSH_LIVESHARE_VIEWER__ : null;
      if (!target) return { mode: 'owner', sessionMode: 'owner', readOnly: false, expiresAt: null, warnings: [], reason: null };
      const basePath = typeof target.basePath === 'string' ? target.basePath : '';
      const shareId = typeof target.shareId === 'string' ? target.shareId : '';
      try {
        const response = await fetch(basePath + '/__liveshare/context?shareId=' + encodeURIComponent(shareId), { credentials: 'same-origin' });
        if (!response || !response.ok) {
          return { mode: 'viewer', sessionMode: 'view', readOnly: true, expiresAt: null, warnings: [], reason: 'context-http-' + (response ? response.status : '?') };
        }
        const data = await response.json();
        const caps = data && data.capabilities && typeof data.capabilities === 'object' ? data.capabilities : {};
        const sessionMode = caps.sessionMode === 'write' ? 'write' : 'view';
        const warnings = [];
        if (caps.sessionMode === undefined) warnings.push('sessionMode 未确认，按只读处理');
        if (caps.online === false) warnings.push('宿主当前不在线');
        return {
          mode: 'viewer',
          sessionMode,
          readOnly: sessionMode !== 'write',
          expiresAt: typeof caps.expiresAt === 'number' ? caps.expiresAt : (typeof caps.expiresAt === 'string' ? caps.expiresAt : null),
          warnings,
          reason: caps.sessionModeReason ?? null,
        };
      } catch (err) {
        return { mode: 'viewer', sessionMode: 'view', readOnly: true, expiresAt: null, warnings: [], reason: 'context-failed' };
      }
    }

    /** 访问态是否只读（owner = false；viewer 只有 sessionMode === 'write' 才可写）。 */
    function isReadOnlyAccess(access) {
      if (!access || typeof access !== 'object') return false;
      if (access.mode === 'owner') return false;
      return access.readOnly === true || access.sessionMode !== 'write';
    }

    /** 把 detail 弄成 [{ turn, blocks:[{kind,text,collapsed?,lineCount?}] }]：优先结构化 transcript，旧数据退回 parseTurns。 */
    function turnsOfDetail(detail) {
      if (detail && Array.isArray(detail.transcript)) {
        const out = detail.transcript.map((turn) => ({
          turn: turn && typeof turn.turn === 'number' ? turn.turn : null,
          blocks: (Array.isArray(turn && turn.blocks) ? turn.blocks : []).map((block) => {
            const text = typeof block?.text === 'string' ? block.text : String(block?.text ?? '');
            const lineCount = typeof block?.lineCount === 'number' ? block.lineCount : Math.max(1, text.split('\n').length);
            const long = text.length > COLLAPSE_CHARS || lineCount > COLLAPSE_LINES;
            return {
              kind: typeof block?.kind === 'string' ? block.kind : 'text',
              text,
              at:block?.at,
              lineCount,
              collapsed: block?.kind === 'system-injection' ? true : (typeof block?.collapsed === 'boolean' ? block.collapsed : (long && (block?.kind === 'user' || block?.kind === 'assistant'))),
            };
          }),
        }));
        return out;
      }
      return detail && typeof detail.text === 'string' ? parseTurns(detail.text) : [];
    }

    /**
     * 0.3.3：简洁/详细模式。
     * 简洁模式只保留用户与管家/子会话真正说出来的话（user / assistant / text）；
     * 系统注入、工具调用、工具结果、结束原因（note）都属于详细模式。
     * 过滤后空掉的轮次直接丢掉，避免「第 N 轮」孤零零挂在那里。
     */
    const SIMPLE_HIDDEN_KINDS = ['system-injection', 'tool', 'result', 'note'];

    function simpleTurns(turns) {
      const out = [];
      for (const turn of Array.isArray(turns) ? turns : []) {
        if (!turn || !Array.isArray(turn.blocks)) continue;
        const blocks = turn.blocks.filter((block) => !SIMPLE_HIDDEN_KINDS.includes(block && block.kind));
        if (blocks.length > 0) out.push({ ...turn, blocks });
      }
      return out;
    }

    // ───────────────────────── 0.3.8：对话滚动定位 ─────────────────────────
    // 距底部不足阈值（48px）就算「在底部」：用户发消息必到底部；在底部时管家新回复跟随下滚；
    // 用户滚到中间阅读时（不在底部），管家返回不改变滚动位置。
    const CHAT_BOTTOM_THRESHOLD = 48;

    function chatDistanceToBottom(el) {
      if (!el || typeof el !== 'object') return 0;
      const scrollHeight = Number(el.scrollHeight) || 0;
      const scrollTop = Number(el.scrollTop) || 0;
      const clientHeight = Number(el.clientHeight) || 0;
      return Math.max(0, scrollHeight - scrollTop - clientHeight);
    }

    function isChatAtBottom(el, threshold) {
      const limit = typeof threshold === 'number' && threshold >= 0 ? threshold : CHAT_BOTTOM_THRESHOLD;
      return chatDistanceToBottom(el) <= limit;
    }

    /** 内容更新后是否应该滚到底部：强制（用户发送/切会话）或原本就在底部；中间阅读时不打扰。 */
    function chatAutoScroll(stick, force) {
      return Boolean(force || stick);
    }

    /**
     * 0.3.10：滚动高亮——按对话容器里各轮的 DOM 位置，找出当前「最上面可见」的一轮。
     * 返回轮次 key（与 data-turn-key 一致）；读不到位置信息时返回 null，调用方保留原高亮。
     */
    function activeTurnFromScroll(el, threshold) {
      if (!el || typeof el !== 'object' || typeof el.querySelectorAll !== 'function') return null;
      let nodes;
      try { nodes = el.querySelectorAll('[data-turn-key]'); } catch (_err) { return null; }
      if (!nodes) return null;
      let containerTop = 0;
      try {
        const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
        if (rect && typeof rect.top === 'number') containerTop = rect.top;
      } catch (_err) { containerTop = 0; }
      const line = containerTop + (typeof threshold === 'number' ? threshold : 24);
      const list = Array.isArray(nodes) ? nodes : Array.from(nodes);
      let first = null;
      let chosen = null;
      for (const node of list) {
        if (!node || typeof node.getAttribute !== 'function') continue;
        const key = node.getAttribute('data-turn-key');
        if (!key) continue;
        if (first === null) first = key;
        let rect = null;
        try { rect = typeof node.getBoundingClientRect === 'function' ? node.getBoundingClientRect() : null; } catch (_err) { rect = null; }
        if (!rect || typeof rect.top !== 'number') continue;
        if (rect.top <= line) chosen = key;
        else if (chosen !== null) break;
      }
      return chosen !== null ? chosen : first;
    }

    /** 与 DSH 原生对话一致的阅读线：取滚动区顶部往下 min(96px, 高度 20%)，小窗保底 24px。 */
    function chatReadingThreshold(el) {
      const height = Number(el && el.clientHeight) || 0;
      if (height <= 0) return 24;
      return Math.max(24, Math.min(96, height * 0.2));
    }

    /** 当前对话容器内最后一个轮次 key（跟尾 / 回到底部时作为高亮轮次）。 */
    function lastTurnFromScroll(el) {
      if (!el || typeof el !== 'object' || typeof el.querySelectorAll !== 'function') return null;
      let nodes;
      try { nodes = el.querySelectorAll('[data-turn-key]'); } catch (_err) { return null; }
      if (!nodes) return null;
      const list = Array.isArray(nodes) ? nodes : Array.from(nodes);
      let last = null;
      for (const node of list) {
        if (!node || typeof node.getAttribute !== 'function') continue;
        const key = node.getAttribute('data-turn-key');
        if (key) last = key;
      }
      return last;
    }

    /**
     * 参照 DSH scrollToTurn 的对齐方式：把目标轮节点滚到滚动区顶部下方 offset 处，
     * 只计算当前滚动容器，不触碰外层页面或其它标签页里的同名节点。
     */
    function turnScrollTarget(el, node, offset) {
      if (!el || !node || typeof el !== 'object' || typeof node !== 'object') return null;
      const gap = typeof offset === 'number' && Number.isFinite(offset) ? offset : 24;
      const current = Number(el.scrollTop) || 0;
      const maxScroll = () => {
        const scrollHeight = Number(el.scrollHeight);
        const clientHeight = Number(el.clientHeight);
        if (!Number.isFinite(scrollHeight) || !Number.isFinite(clientHeight)) return null;
        return Math.max(0, scrollHeight - clientHeight);
      };
      let target = null;
      try {
        if (typeof el.getBoundingClientRect === 'function' && typeof node.getBoundingClientRect === 'function') {
          const elRect = el.getBoundingClientRect();
          const nodeRect = node.getBoundingClientRect();
          const elTop = elRect && Number(elRect.top);
          const nodeTop = nodeRect && Number(nodeRect.top);
          if (Number.isFinite(elTop) && Number.isFinite(nodeTop)) {
            target = Math.max(0, current + (nodeTop - elTop) - gap);
          }
        }
      } catch (_err) { target = null; }
      if (target === null && typeof node.offsetTop === 'number' && Number.isFinite(node.offsetTop)) {
        target = Math.max(0, node.offsetTop - gap);
      }
      if (target === null) return null;
      const max = maxScroll();
      return max !== null ? Math.min(max, target) : target;
    }

    /** 短哈希（FNV-1a 变体），给回复签名用，不用于安全用途。 */
    function replyHash(text) {
      const source = String(text ?? '');
      let hash = 0x811c9dc5;
      for (let i = 0; i < source.length; i++) {
        hash ^= source.charCodeAt(i);
        hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
      }
      return hash.toString(16);
    }

    /**
     * 0.3.8：从 detail 取「最后一条管家回复」的签名（轮次 + 长度 + 哈希）。
     * 没有管家回复返回 ''。用于侧栏小红点：签名变了且用户没在看管家对话 → 亮红点。
     */
    function lastAssistantSignature(detail) {
      const turns = turnsOfDetail(detail);
      for (let i = turns.length - 1; i >= 0; i--) {
        const blocks = Array.isArray(turns[i] && turns[i].blocks) ? turns[i].blocks : [];
        for (let j = blocks.length - 1; j >= 0; j--) {
          const block = blocks[j];
          if (!block || block.kind !== 'assistant') continue;
          const text = typeof block.text === 'string' ? block.text : String(block.text ?? '');
          if (text.trim() === '') continue;
          const turn = turns[i].turn === null || turns[i].turn === undefined ? 'raw' : turns[i].turn;
          return turn + '|' + text.length + '|' + replyHash(text);
        }
      }
      return '';
    }

    /**
     * 侧栏小红点的判定（纯函数，便于测试）：
     * - 没有当前回复签名 → 'none'；
     * - 还没有已读基线 → 'baseline'（只记录，不亮红点）；
     * - 与已读签名不同 → 'unread'；相同 → 'seen'。
     */
    function stewardUnreadState(seenSignature, currentSignature) {
      if (!currentSignature) return 'none';
      if (!seenSignature) return 'baseline';
      return currentSignature === seenSignature ? 'seen' : 'unread';
    }

    /**
     * 0.3.10：面板默认打开总管家对话——snapshot 到达后是否应自动选中总管家。
     * 只在「还没自动选过 / 当前没选中任何会话 / 停在对话页 / snapshot 里有总管家」时返回其 sessionId。
     */
    function autoStewardSelection(snapshot, selected, tab, alreadyDone) {
      if (alreadyDone) return '';
      if (selected !== null && selected !== undefined) return '';
      if (tab !== 'chat') return '';
      const sid = snapshot && snapshot.stewardId ? String(snapshot.stewardId) : '';
      if (!sid) return '';
      const found = findRowInSnapshot(Array.isArray(snapshot.rows) ? snapshot.rows : [], sid);
      if (!found || !found.row) return '';
      return sid;
    }

    /** 自动通知里的子会话数量：「[自动通知] 3 个子会话…」or 列表行数；读不到就当 1。 */
    function parseAutoNotifyCount(text) {
      const value = String(text || '');
      const match = value.match(/\[自动通知\]\s*(\d+)\s*个/);
      if (match) {
        const n = Number(match[1]);
        if (Number.isFinite(n) && n > 0) return n;
      }
      const lines = value.split('\n').filter((line) => /^\s*-\s+/.test(line));
      return Math.max(1, lines.length);
    }

    /** 头像取值分类：图片（data:image base64 或 http(s) 地址）/ 短文字或 emoji / 空。 */
    function avatarKind(value) {
      const text = typeof value === 'string' ? value.trim() : '';
      if (text === '') return 'none';
      if (/^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(text)) return 'image';
      if (/^https?:\/\/\S+$/i.test(text) && text.length <= 2048) return 'image';
      return 'text';
    }

    // ───────────────────────── 0.3.11：提纲四节（目标 / 已完成 / 正在做 / 阻碍） ─────────────────────────
    // 提纲由模型按四节生成：「目标：」「已完成：」「正在做：」「阻碍：」。面板与总览页都按节渲染成
    // 带颜色标签的块，方便一眼分清四类信息；没有节前缀的旧提纲（或骨架稿）原样按纯文本显示。

    const OUTLINE_SECTION_DEFS = [
      { key: 'goal', labelKey: 'outlineGoal', aliases: ['目标', '目的', '目标是什么'] },
      { key: 'done', labelKey: 'outlineDone', aliases: ['已完成', '已做', '已做完', '完成', '完成情况'] },
      { key: 'doing', labelKey: 'outlineDoing', aliases: ['正在做', '正在进行', '在做', '进行中', '当前在做'] },
      { key: 'blocked', labelKey: 'outlineBlocked', aliases: ['阻碍', '卡点', '阻塞', '卡住', '卡着', '遇到的问题'] },
    ];

    /** 识别一行是否四节之一的标题；是则返回 { key, labelKey, content }，否则 null。 */
    function matchOutlineHeading(line) {
      let text = String(line ?? '').trim();
      if (text === '') return null;
      // 去掉 Markdown 列表 / 标题前缀（#、-、•、*、1.、1、）
      text = text.replace(/^(?:(?:#{1,6}\s*)|(?:[-•*]\s+)|(?:\d+[.、)）]\s*))+/, '');
      // 去掉强调标记 ** / __
      text = text.replace(/^(?:\*\*|__)\s*/, '');
      let alias = '';
      let content = '';
      // 【目标】xxx / [目标] xxx
      const bracket = /^[【\[]\s*([^】\]]+?)\s*[】\]]\s*[:：]?\s*(.*)$/.exec(text);
      if (bracket) {
        alias = bracket[1];
        content = bracket[2];
      } else {
        const plain = /^([^:：\n]{1,10})\s*(?:\*\*|__)?\s*[:：]\s*(.*)$/.exec(text);
        if (plain) {
          alias = plain[1];
          content = plain[2];
        } else {
          const bare = /^([^:：\n]{1,10})\s*(?:\*\*|__)?\s*$/.exec(text);
          if (!bare) return null;
          alias = bare[1];
          content = '';
        }
      }
      alias = alias.replace(/[*_`]/g, '').trim();
      const def = OUTLINE_SECTION_DEFS.find((item) => item.aliases.includes(alias));
      if (!def) return null;
      content = content.replace(/^(?:\*\*|__)\s*/, '').replace(/\s*(?:\*\*|__)\s*$/, '').trim();
      return { key: def.key, labelKey: def.labelKey, content };
    }

    /**
     * 把提纲文本拆成四节。返回 { sections: [{ key, labelKey, text }], rest: string[] }。
     * 节标题之后、下一个节标题之前的多行都算这一节的正文（去掉行首列表符号）。
     * 没有任何节标题时 sections 为空，调用方按纯文本兜底。
     */
    function parseOutlineSections(text) {
      const raw = typeof text === 'string' ? text.replace(/\r\n?/g, '\n') : '';
      const sections = [];
      const rest = [];
      let current = null;
      for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (trimmed === '') continue;
        const heading = matchOutlineHeading(trimmed);
        if (heading) {
          current = { key: heading.key, labelKey: heading.labelKey, lines: [] };
          if (heading.content !== '') current.lines.push(heading.content);
          sections.push(current);
          continue;
        }
        // 首行若只是「总管家提纲 / 提纲 / Outline」这类标题且后面还有四节标题，跳过它，避免和面板标题重复
        if (sections.length === 0 && rest.length === 0 && current === null
          && /^(?:#{1,6}\s*)?(?:总管家)?提纲\s*$|^(?:steward\s+)?outline\s*$/i.test(trimmed)) {
          continue;
        }
        const body = trimmed.replace(/^[-•*]\s+/, '');
        if (current) current.lines.push(body);
        else rest.push(body);
      }
      return {
        sections: sections.map((section) => ({ key: section.key, labelKey: section.labelKey, text: section.lines.join('\n') })),
        rest,
      };
    }

    // ───────────────────────────── Markdown（0.3.4） ─────────────────────────────
    // 纯客户端安全渲染：不拼 HTML 字符串、不走 dangerouslySetInnerHTML；React 文本节点天然转义，
    // 原始 HTML 只会当成普通文字显示。链接只放行 http/https。

    function safeMarkdownHref(raw) {
      const url = String(raw ?? '').trim();
      if (url === '') return '';
      if (/^https?:\/\/[^\s]+$/i.test(url)) return url;
      return '';
    }

    const MD_INLINE_SOURCE = '(`+)([\\s\\S]*?)\\1|\\[([^\\]]+)\\]\\(([^)\\s]+)\\)|\\*\\*([\\s\\S]+?)\\*\\*|__([\\s\\S]+?)__|~~([\\s\\S]+?)~~|\\*([^*\\n]+)\\*|_([^_\\n]+)_';

    function renderInlineMarkdown(source, keyPrefix) {
      const text = String(source ?? '');
      const out = [];
      let last = 0;
      let index = 0;
      let match;
      // 每次递归用独立的 RegExp 实例：共享同一个 g 正则会互相重置 lastIndex，递归时变成死循环
      const re = new RegExp(MD_INLINE_SOURCE, 'g');
      const pushText = (value) => {
        if (value !== '') out.push(value);
      };
      while ((match = re.exec(text)) !== null) {
        if (match.index > last) pushText(text.slice(last, match.index));
        const key = keyPrefix + '-i' + (index++);
        if (match[1] !== undefined) {
          out.push(h('code', { key, className: 'stw-md-code' }, match[2]));
        } else if (match[3] !== undefined) {
          const label = match[3];
          const href = safeMarkdownHref(match[4]);
          if (href === '') {
            out.push(label);
            if (match[4]) pushText(' (' + match[4] + ')');
          } else {
            out.push(h('a', {
              key, className: 'stw-md-link', href, target: '_blank', rel: 'noreferrer noopener',
              title: href,
            }, label));
          }
        } else if (match[5] !== undefined || match[6] !== undefined) {
          out.push(h('strong', { key, className: 'stw-md-strong' }, renderInlineMarkdown(match[5] !== undefined ? match[5] : match[6], key)));
        } else if (match[7] !== undefined) {
          out.push(h('del', { key, className: 'stw-md-del' }, renderInlineMarkdown(match[7], key)));
        } else {
          const inner = match[8] !== undefined ? match[8] : match[9];
          out.push(h('em', { key, className: 'stw-md-em' }, renderInlineMarkdown(inner, key)));
        }
        last = match.index + match[0].length;
      }
      if (last < text.length) pushText(text.slice(last));
      return out;
    }

    function markdownParagraph(lines, keyPrefix) {
      const parts = [];
      lines.forEach((line, index) => {
        if (index > 0) parts.push(h('br', { key: 'br-' + index }));
        parts.push(...renderInlineMarkdown(line, keyPrefix + '-l' + index));
      });
      return h('p', { key: keyPrefix, className: 'stw-md-p' }, ...parts);
    }

    /** GFM 表格分隔行：| --- | :--: | ---: |（至少一个单元格，允许没有首尾竖线）。 */
    function isMarkdownTableDelimiter(line) {
      const text = String(line ?? '').trim();
      if (text === '' || text.indexOf('-') === -1) return false;
      const body = text.replace(/^\|/, '').replace(/\|$/, '');
      const cells = body.split('|').map((cell) => cell.trim());
      if (cells.length === 0 || cells.length > 12) return false;
      return cells.every((cell) => /^:?-{1,}:?$/.test(cell));
    }

    /**
     * 把一行表格拆成单元格：支持 `\|` 转义与行内代码里的竖线（`a|b` 不拆）。
     * 首尾的竖线去掉，空单元格保留（占位）。
     */
    function splitMarkdownTableRow(line) {
      let text = String(line ?? '').trim();
      if (text.startsWith('|')) text = text.slice(1);
      if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1);
      const cells = [];
      let current = '';
      let inCode = false;
      for (let i = 0; i < text.length; i += 1) {
        const ch = text[i];
        if (ch === '\\' && text[i + 1] === '|') { current += '|'; i += 1; continue; }
        if (ch === '`') { inCode = !inCode; current += ch; continue; }
        if (ch === '|' && !inCode) { cells.push(current.trim()); current = ''; continue; }
        current += ch;
      }
      cells.push(current.trim());
      return cells;
    }

    /** 解析一行的单元格对齐：:-- 左、:-: 中、--: 右、--- 默认。 */
    function markdownTableAlign(line) {
      const body = String(line ?? '').trim().replace(/^\|/, '').replace(/\|$/, '');
      return body.split('|').map((cell) => {
        const value = cell.trim();
        const left = value.startsWith(':');
        const right = value.endsWith(':');
        return left && right ? 'center' : (right ? 'right' : (left ? 'left' : ''));
      });
    }

    function markdownBlocks(source) {
      const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
      const blocks = [];
      let i = 0;
      const startsBlock = (line) => /^(```|#{1,6}\s|>\s?|[-*+]\s+|\d+[.)]\s+|\s*(?:-{3,}|\*{3,}|_{3,})\s*$)/.test(line);
      while (i < lines.length) {
        const line = lines[i];
        if (line.trim() === '') { i += 1; continue; }
        // 0.3.7：GFM 管道表格——表头行 + 分隔行，后面跟着若干数据行。
        if (line.indexOf('|') !== -1 && i + 1 < lines.length && isMarkdownTableDelimiter(lines[i + 1])) {
          const header = splitMarkdownTableRow(line);
          const align = markdownTableAlign(lines[i + 1]);
          const rows = [];
          let j = i + 2;
          while (j < lines.length && lines[j].trim() !== '' && lines[j].indexOf('|') !== -1 && !/^```/.test(lines[j].trim())) {
            rows.push(splitMarkdownTableRow(lines[j]));
            j += 1;
          }
          if (rows.length > 0 || header.length > 1) {
            blocks.push({ type: 'table', header, align, rows });
            i = j;
            continue;
          }
        }
        const fence = /^```([\w+-]*)\s*$/.exec(line);
        if (fence) {
          const body = [];
          i += 1;
          while (i < lines.length && !/^```\s*$/.test(lines[i])) { body.push(lines[i]); i += 1; }
          if (i < lines.length) i += 1;
          blocks.push({ type: 'code', lang: fence[1] || '', text: body.join('\n') });
          continue;
        }
        const heading = /^(#{1,6})\s+(.*)$/.exec(line);
        if (heading) {
          blocks.push({ type: 'heading', level: heading[1].length, text: heading[2] });
          i += 1;
          continue;
        }
        if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
          blocks.push({ type: 'hr' });
          i += 1;
          continue;
        }
        if (/^>\s?/.test(line)) {
          const quoted = [];
          while (i < lines.length && /^>\s?/.test(lines[i])) { quoted.push(lines[i].replace(/^>\s?/, '')); i += 1; }
          blocks.push({ type: 'quote', text: quoted.join('\n') });
          continue;
        }
        const listMatch = /^\s*([-*+]|\d+[.)])\s+/.exec(line);
        if (listMatch) {
          const ordered = /\d/.test(listMatch[1]);
          const items = [];
          while (i < lines.length) {
            const m = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i]);
            if (!m || (/\d/.test(m[1]) !== ordered)) break;
            items.push(m[2]);
            i += 1;
            // 续行（缩进的普通文本）并进当前项
            while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !/^\s*(?:[-*+]|\d+[.)])\s+/.test(lines[i])) {
              items[items.length - 1] += '\n' + lines[i].trim();
              i += 1;
            }
          }
          blocks.push({ type: ordered ? 'ol' : 'ul', items });
          continue;
        }
        const para = [];
        while (i < lines.length && lines[i].trim() !== '' && !startsBlock(lines[i])) {
          // 段落后面的表格（中间没有空行）也要在此断开，否则表头会被吞进段落。
          if (lines[i].indexOf('|') !== -1 && i + 1 < lines.length && isMarkdownTableDelimiter(lines[i + 1])) break;
          para.push(lines[i]);
          i += 1;
        }
        if (para.length === 0) { para.push(line); i += 1; }
        blocks.push({ type: 'paragraph', lines: para });
      }
      return blocks;
    }

    /**
     * 渲染一段 Markdown，返回 React 节点（数组）。支持代码块、标题、引用、有序/无序列表、
     * 分隔线、粗体/斜体/删除线、行内代码、安全链接与段落换行。
     */
    function renderMarkdown(source, keyPrefix) {
      const prefix = String(keyPrefix ?? 'md');
      const blocks = markdownBlocks(source);
      if (blocks.length === 0) return [];
      return blocks.map((block, bi) => {
        const key = prefix + '-b' + bi;
        if (block.type === 'code') {
          return h('pre', { key, className: 'stw-md-pre', 'data-lang': block.lang || undefined },
            h('code', { className: 'stw-md-codeblock' }, block.text));
        }
        if (block.type === 'heading') {
          const tag = 'h' + Math.max(1, Math.min(6, block.level));
          return h(tag, { key, className: 'stw-md-h stw-md-h' + block.level }, ...renderInlineMarkdown(block.text, key));
        }
        if (block.type === 'hr') return h('hr', { key, className: 'stw-md-hr' });
        if (block.type === 'quote') {
          return h('blockquote', { key, className: 'stw-md-quote' },
            ...renderMarkdown(block.text, key + '-q'));
        }
        if (block.type === 'ul' || block.type === 'ol') {
          const tag = block.type;
          return h(tag, { key, className: 'stw-md-list' },
            block.items.map((item, ii) => {
              const itemLines = String(item).split('\n');
              const parts = [];
              itemLines.forEach((lineText, li) => {
                if (li > 0) parts.push(h('br', { key: 'br-' + li }));
                parts.push(...renderInlineMarkdown(lineText, key + '-i' + ii + '-' + li));
              });
              return h('li', { key: key + '-li' + ii, className: 'stw-md-li' }, ...parts);
            }));
        }
        if (block.type === 'table') {
          // 0.3.7：Markdown 表格渲染成真正的 table，而不是把 | --- | 当段落文字
          const cellStyle = (col) => {
            const value = block.align[col];
            return value ? { textAlign: value } : undefined;
          };
          const cell = (tag, value, r, c) => h(tag, {
            key: key + '-' + tag + '-' + r + '-' + c,
            className: 'stw-md-td' + (tag === 'th' ? ' stw-md-th' : ''),
            style: cellStyle(c),
          }, ...renderInlineMarkdown(String(value ?? '').replace(/\\\|/g, '|'), key + '-' + r + '-' + c));
          return h('div', { key, className: 'stw-md-table-wrap' },
            h('table', { className: 'stw-md-table' },
              h('thead', null,
                h('tr', null,
                  block.header.map((value, c) => h('th', {
                    key: key + '-th-' + c,
                    className: 'stw-md-td stw-md-th',
                    style: cellStyle(c),
                  }, ...renderInlineMarkdown(String(value ?? ''), key + '-th-' + c))))),
              h('tbody', null,
                block.rows.map((row, r) => h('tr', {
                  key: key + '-tr-' + r,
                  className: 'stw-md-tr',
                }, block.header.map((_h, c) => cell('td', row[c] ?? '', r, c)))))));
        }
        return markdownParagraph(block.lines, key);
      });
    }

    function formatTime(value) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '—';
      const diff = Date.now() - value;
      if (diff < 60000) return Math.max(0, Math.round(diff / 1000)) + 's';
      if (diff < 3600000) return Math.round(diff / 60000) + 'm';
      if (diff < 86400000) return Math.round(diff / 3600000) + 'h';
      const d = new Date(value);
      return (d.getMonth() + 1) + '/' + d.getDate();
    }

    function formatIsoTime(value) {
      if (value === null || value === undefined || value === '') return '—';
      const d = new Date(value);
      if (Number.isNaN(d.getTime())) return '—';
      const pad = (n) => String(n).padStart(2, '0');
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
    }

    /**
     * 0.3.9：活跃时间的新鲜度分档（纯函数，便于测试）。10 分钟内 hot，1 小时内 warm，更早 cool，没有时间 none。
     */
    function activeHeat(value, now) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 'none';
      const current = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
      const diff = current - value;
      if (diff < 10 * 60 * 1000) return 'hot';
      if (diff < 60 * 60 * 1000) return 'warm';
      return 'cool';
    }

    /** 只把「看起来就是 qrcode 库吐出的纯 <svg>」交给 dangerouslySetInnerHTML。 */
    function isSafeQrSvg(svg) {
      return typeof svg === 'string'
        && svg.trim().startsWith('<svg')
        && !/<script/i.test(svg)
        && !/\son\w+\s*=/i.test(svg);
    }

    // Status is presentation only; never rewrite session state or treat an unknown as idle.
    function cruiseBuckets(row) {
      if (row?.status === 'needs-you' || row?.pendingQuestions > 0 || row?.pendingCards > 0) return 'action';
      if (row?.status === 'working' || row?.status === 'queued' || row?.queueCount > 0) return 'working';
      if (row?.status === 'idle' || row?.status === 'cold') return 'quiet';
      return 'unknown';
    }

    function cruiseMatches(row, query) {
      const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      if (!terms.length) return true;
      const summary = [row, ...(Array.isArray(row.children) ? row.children : [])].map(r =>
        [r?.display, r?.alias, r?.title, r?.sessionId, r?.tag, r?.customLabel, r?.model?.label, r?.model?.provider, r?.model?.model].filter(Boolean).join(' ')
      ).join(' ').toLowerCase();
      return terms.every(term => summary.includes(term));
    }

    const STATUS_META = {
      working: { labelKey: 'status_working', color: 'var(--dsw-alias-state-warn-primary)' },
      'needs-you': { labelKey: 'status_needs', color: 'var(--dsw-alias-state-error-primary)' },
      queued: { labelKey: 'status_queued', color: 'var(--dsw-alias-brand-primary)' },
      idle: { labelKey: 'status_idle', color: 'var(--dsw-alias-state-success-primary)' },
      cold: { labelKey: 'status_cold', color: 'var(--dsw-alias-label-secondary)' },
      unknown: { labelKey: 'status_unknown', color: 'var(--dsw-alias-label-secondary)' },
    };

    /**
     * 把一层的扁平 children 列表按 parentId 挂成树。
     * - parentId === rootId / 找不到父节点 / 自指，都当成根的直接子节点（不丢项）。
     * - parentId 链成环时也能兜底（剩下的节点按原顺序挂在根下）。
     * - 返回节点：{ sessionId, row, depth, indent, children }。
     *   indent 是限幅后的缩进级别（0..6）；找不到 parent 时用 row.depth 兜底。
     */
    function buildChildTree(children, rootId) {
      if (!Array.isArray(children)) return [];
      const rootKey = rootId === null || rootId === undefined ? null : String(rootId);
      const order = [];
      const nodes = new Map();
      for (const item of children) {
        if (!item || typeof item !== 'object' || item.sessionId === null || item.sessionId === undefined) continue;
        const id = String(item.sessionId);
        if (nodes.has(id)) continue;
        const node = { id, item };
        nodes.set(id, node);
        order.push(node);
      }
      const byParent = new Map();
      const rootEntries = [];
      for (const node of order) {
        const rawParent = node.item.parentId;
        const parentId = rawParent === null || rawParent === undefined ? null : String(rawParent);
        if (parentId !== null && parentId !== node.id && nodes.has(parentId)) {
          if (!byParent.has(parentId)) byParent.set(parentId, []);
          byParent.get(parentId).push(node);
        } else {
          rootEntries.push({ node, known: parentId !== null && parentId === rootKey });
        }
      }
      const placed = new Set();
      const build = (entry, depth) => {
        if (placed.has(entry.node.id)) return null;
        placed.add(entry.node.id);
        const kids = [];
        for (const kid of (byParent.get(entry.node.id) || [])) {
          const built = build({ node: kid, known: true }, depth + 1);
          if (built) kids.push(built);
        }
        let indent = depth;
        if (depth === 0 && !entry.known) {
          const declared = Number(entry.node.item.depth);
          indent = Number.isFinite(declared) && declared > 1 ? Math.floor(declared) - 1 : 0;
        }
        return {
          sessionId: entry.node.item.sessionId,
          row: entry.node.item,
          depth,
          indent: Math.min(Math.max(indent, 0), 6),
          children: kids,
        };
      };
      const out = [];
      for (const entry of rootEntries) {
        const built = build(entry, 0);
        if (built) out.push(built);
      }
      for (const node of order) {
        if (placed.has(node.id)) continue;
        const built = build({ node, known: false }, 0);
        if (built) out.push(built);
      }
      return out;
    }

    /** 在 rows（含各 row.children 的扁平子会话）里找会话；返回 { row, top }。 */
    function findRowInSnapshot(rows, sessionId) {
      if (!Array.isArray(rows) || sessionId === null || sessionId === undefined) return null;
      const seen = new Set();
      const visit = (item, top) => {
        if (!item || typeof item !== 'object') return null;
        const id = item.sessionId === null || item.sessionId === undefined ? null : String(item.sessionId);
        if (id !== null) {
          if (seen.has(id)) return null;
          seen.add(id);
        }
        if (item.sessionId === sessionId) return { row: item, top };
        if (Array.isArray(item.children)) {
          for (const child of item.children) {
            const hit = visit(child, false);
            if (hit) return hit;
          }
        }
        return null;
      };
      for (const row of rows) {
        const hit = visit(row, true);
        if (hit) return hit;
      }
      return null;
    }

    /**
     * 解析 buildDetail() 的纯文本原文。
     * 返回 [{ turn: number|null, blocks: [{ kind, text }] }]；kind ∈ user|assistant|tool|result|note|text。
     * 没有轮次标题的文字也会保留为 turn:null 的一段（UI 原文兜底）。
     */
    function parseTurns(text) {
      const raw = typeof text === 'string' ? text : '';
      if (raw.trim() === '') return [];
      const lines = raw.replace(/\r\n?/g, '\n').split('\n');
      const turns = [];
      let current = null;
      const isBlankTurn = (turn) => !!turn && turn.turn === null
        && turn.blocks.every((block) => block.kind === 'text' && block.text.trim() === '');
      const add = (block) => {
        if (!current) {
          current = { turn: null, blocks: [] };
          turns.push(current);
        }
        const list = current.blocks;
        if (block.kind === 'text' && list.length > 0 && list[list.length - 1].kind === 'text') {
          list[list.length - 1].text += '\n' + block.text;
        } else {
          list.push(block);
        }
      };
      for (const line of lines) {
        const heading = /^—\s*第\s*(\d+)\s*轮\s*—$/.exec(line.trim());
        if (heading) {
          if (isBlankTurn(current)) turns.pop();
          current = { turn: Number(heading[1]), blocks: [] };
          turns.push(current);
          continue;
        }
        const trimmed = line.trim();
        // buildDetail 的 assistant/工具行可能带前导空格（测试/旧日志也是），统一按 trim 后识别。
        // 0.3.6：正式文本改用「用户：/助手：/工具：」；旧日志里的 👤/🐳/🔧 前缀仍兼容读取，但不再输出。
        if (/^(?:用户：|用户:|👤)/.test(trimmed)) { add({ kind: 'user', text: trimmed.replace(/^(?:用户：|用户:|👤)\s?/, '') }); continue; }
        if (/^(?:助手：|助手:|🐳)/.test(trimmed)) { add({ kind: 'assistant', text: trimmed.replace(/^(?:助手：|助手:|🐳)\s?/, '') }); continue; }
        if (/^(?:工具：|工具:|🔧)/.test(trimmed)) { add({ kind: 'tool', text: trimmed.replace(/^(?:工具：|工具:|🔧)\s?/, '') }); continue; }
        if (/^(✓|✗)/.test(trimmed)) { add({ kind: 'result', text: trimmed }); continue; }
        if (/^（(这一轮被打断了|结束原因：.*)）$/.test(trimmed)) { add({ kind: 'note', text: trimmed }); continue; }
        add({ kind: 'text', text: line });
      }
      return turns.filter((turn) => !isBlankTurn(turn));
    }

    /** DFS 展平一棵子树；被折叠节点的后代不输出。 */
    function flattenTree(forest, collapsed) {
      const out = [];
      const visit = (nodes) => {
        for (const node of nodes) {
          const hasChildren = Array.isArray(node.children) && node.children.length > 0;
          const isCollapsed = Boolean(hasChildren && collapsed && collapsed[node.sessionId]);
          out.push({ node, hasChildren, collapsed: isCollapsed });
          if (hasChildren && !isCollapsed) visit(node.children);
        }
      };
      visit(Array.isArray(forest) ? forest : []);
      return out;
    }

    function questionKey(q, index) {
      return q && q.id !== undefined && q.id !== null ? String(q.id) : 'q' + index;
    }

    /** 把 model.catalog 拍平成 [{ value, provider, model, label }]。 */
    function modelOptionsFromCatalog(catalog) {
      const out = [];
      const groups = catalog && Array.isArray(catalog.groups) ? catalog.groups : [];
      for (const group of groups) {
        if (!group || typeof group !== 'object') continue;
        const models = Array.isArray(group.models) ? group.models : [];
        for (const model of models) {
          if (!model || model.id === undefined || model.id === null) continue;
          const provider = group.id === undefined || group.id === null ? '' : String(group.id);
          const id = String(model.id);
          const name = model.name ? String(model.name) : id;
          const groupName = group.name ? String(group.name) : provider;
          out.push({
            value: provider + '\u0000' + id,
            provider,
            model: id,
            label: name + ' · ' + groupName,
          });
        }
      }
      return out;
    }

    function StarIcon({ filled }) {
      return h('svg', {
        width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true, focusable: 'false',
        style: { flex: '0 0 auto' },
      }, h('path', {
        d: 'M8 1.6l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.4l-3.8 2 .7-4.3-3.1-3 4.3-.6z',
        fill: filled ? 'var(--dsw-alias-brand-primary)' : 'none',
        stroke: filled ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-secondary)',
        strokeWidth: 1.2, strokeLinejoin: 'round',
      }));
    }

    // 0.3.8：侧栏图标上的小红点——模块级共享状态，面板与宿主侧栏图标都能读到。
    const iconUnread = { value: false, listeners: new Set() };
    function setIconUnread(next) {
      const value = Boolean(next);
      if (iconUnread.value === value) return;
      iconUnread.value = value;
      for (const listener of Array.from(iconUnread.listeners)) {
        try { listener(value); } catch (_err) { /* 某个订阅方异常不影响其它 */ }
      }
    }

    // 0.3.10：已读签名改成模块级共享（面板与宿主侧栏轮询共用），否则面板关着时
    // 侧栏轮询读到的是旧 localStorage、面板里看过的消息又会重新亮红点。
    let seenRepliesCache = null;
    function seenRepliesMap() {
      if (seenRepliesCache === null) seenRepliesCache = loadSeenReplies();
      return seenRepliesCache;
    }
    function rememberSeenReply(sessionId, signature) {
      const map = { ...seenRepliesMap(), [sessionId]: signature };
      seenRepliesCache = map;
      saveSeenReplies(map);
      return map;
    }

    // 面板当前是否正在看总管家对话（由 PanelApp 渲染时写入；面板卸载后清空）。
    const sidebarView = { sid: null, viewing: false };
    // 0.3.10：模块级未读轮询——不依赖 PanelApp 挂载。面板没打开时宿主左侧插件栏也能亮红点。
    const sidebarCheck = { checking: false, checked: false, sid: null, updated: null, lastAt: 0 };
    async function refreshSidebarUnread() {
      if (sidebarCheck.checking) return;
      // 面板与宿主侧栏各有一个定时器，1 秒内只查一次，避免重复请求
      const now = Date.now();
      if (sidebarCheck.lastAt && now - sidebarCheck.lastAt < 1000) return;
      sidebarCheck.lastAt = now;
      if (sidebarView.viewing) {
        setIconUnread(false);
        return;
      }
      sidebarCheck.checking = true;
      try {
        const snap = await call('snapshot',{sidebarOnly:true});
        const sid = snap && snap.stewardId ? String(snap.stewardId) : '';
        if (!sid) {
          setIconUnread(false);
          return;
        }
        const found = findRowInSnapshot(Array.isArray(snap.rows) ? snap.rows : [], sid);
        const updated = found && found.row && found.row.updatedAt !== undefined && found.row.updatedAt !== null
          ? String(found.row.updatedAt)
          : '';
        // updatedAt 没变且上次已经查过：不必再读详情；读不到 updatedAt 时每次都查
        if (sidebarCheck.checked && sidebarCheck.sid === sid && updated !== '' && sidebarCheck.updated === updated) return;
        const value = await call('detail', { sessionId: sid, turns: 1, includeTools: false, sidebarOnly:true });
        // 等待期间用户切到了管家对话：按已读处理，不亮红点
        if (sidebarView.viewing && sidebarView.sid === sid) {
          const liveSig = lastAssistantSignature(value);
          if (liveSig) rememberSeenReply(sid, liveSig);
          setIconUnread(false);
          sidebarCheck.sid = sid;
          sidebarCheck.updated = updated;
          sidebarCheck.checked = true;
          return;
        }
        const sig = lastAssistantSignature(value);
        const seen = seenRepliesMap()[sid] || '';
        const state = stewardUnreadState(seen, sig);
        if (state === 'baseline') {
          // 首次运行只记基线，不把历史回复当新消息
          if (sig) rememberSeenReply(sid, sig);
          setIconUnread(false);
        } else if (state === 'unread') {
          setIconUnread(true);
        } else if (state === 'none') {
          setIconUnread(false);
        }
        // state === 'seen' 时保持现状（可能是面板里刚熄掉的红点），无需再通知
        sidebarCheck.sid = sid;
        sidebarCheck.updated = updated;
        sidebarCheck.checked = true;
      } catch (_err) {
        /* 拉不到就等下一轮 */
      } finally {
        sidebarCheck.checking = false;
      }
    }

    function PanelIcon({ size, active }) {
      const dim = size || 16;
      const stroke = active ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-label-secondary)';
      return h('svg', {
        width: dim, height: dim, viewBox: '0 0 36 36', 'aria-hidden': true, focusable: 'false', fill: 'none',
      },
      h('rect', { x: 12.5, y: 12.5, width: 11, height: 11, rx: 2.5, fill: stroke }),
      h('g', { fill: 'none', stroke, strokeWidth: 2.2, strokeLinecap: 'round', strokeLinejoin: 'round' },
        h('path', { d: 'M7 6.5h20' }),
        h('path', { d: 'M24 3.5l3 3-3 3' }),
        h('path', { d: 'M29 29.5H9' }),
        h('path', { d: 'M12 26.5l-3 3 3 3' })));
    }

    /**
     * 0.3.10：宿主侧栏面板行的行尾内容（官方 sidebar.panellist.trailing 槽位）。
     * 展开态显示在标题后，折叠窄栏显示在图标右上角；行内不能放可交互元素，装饰内容设 aria-hidden。
     * 用内联样式，避免依赖 PanelApp 里的 <style> 是否挂载。
     */
    function SidebarTrailing() {
      const [unread, setUnread] = React.useState(iconUnread.value);
      React.useEffect(() => {
        iconUnread.listeners.add(setUnread);
        setUnread(iconUnread.value);
        // 0.3.10：侧栏组件挂载时启动未读轮询（不依赖主面板是否打开）
        void refreshSidebarUnread();
        const timer = setInterval(() => {
          if (typeof document !== 'undefined' && document.hidden) return;
          void refreshSidebarUnread();
        }, REFRESH_MS);
        const onVisible = () => { if (typeof document === 'undefined' || !document.hidden) void refreshSidebarUnread(); };
        if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('visibilitychange', onVisible);
        return () => {
          iconUnread.listeners.delete(setUnread);
          clearInterval(timer);
          if (typeof document !== 'undefined' && document.removeEventListener) document.removeEventListener('visibilitychange', onVisible);
        };
      }, []);
      if (!unread) return null;
      return h('span', {
        className: 'stw-sidebar-unread',
        'aria-hidden': 'true',
        style: {
          display: 'inline-block',
          width: '8px',
          height: '8px',
          borderRadius: '50%',
          background: 'var(--dsw-alias-state-error-primary, #e5484d)',
          boxShadow: '0 0 0 1.5px var(--dsw-alias-bg-base, #ffffff)',
        },
      });
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        runtimeCtx = ctx;
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'steward: dictionaries');
        const t = ctx.locale.bind(NS);

        /** 打开某会话（viewer 端没有 uiWorkspace 时禁用按钮，不假装能跳）。 */
        // Cordis array dependencies are mandatory. Optional navigation must not prevent a viewer
        // (or an older host without uiWorkspace) from mounting the panel at all.
        let workspace = null;
        let nativeList = null;
        if (typeof ctx.inject === 'function') {
          ctx.inject(['uiWorkspace'], (provider) => {
            const service = provider.uiWorkspace;
            provider.effect(() => {
              workspace = service;
              return () => { if (workspace === service) workspace = null; };
            });
          });
          ctx.inject(['uiWorkspace','sessions','workspaces','uiSession','layout'], (provider) => {
            const services = {workspace:provider.uiWorkspace, sessions:provider.sessions, workspaces:provider.workspaces,
              current:provider.uiSession.adapter?.current, layout:provider.layout};
            provider.effect(() => {
              if (typeof services.current?.getSnapshot === 'function' && typeof services.sessions?.using === 'function'
                && typeof services.layout?.beginNavigation === 'function' && typeof services.layout?.selectPanel === 'function'
                && typeof services.layout?.panelInfo?.getSnapshot === 'function') nativeList = services;
              return () => { if (nativeList === services) nativeList = null; };
            });
          });
        } else {
          workspace = ctx.uiWorkspace || null;
        }
        const nativeAvailable = () => typeof workspace?.openSession === 'function';
        const openSession = (target) => {
          try {
            if (nativeAvailable()) {
              workspace.openSession(target);
              return true;
            }
          } catch (_error) { /* 手机端可能没有工作区导航 */ }
          return false;
        };

        // ───────────────────────── 主面板 ─────────────────────────

        function PanelApp() {
          const [snapshot, setSnapshot] = React.useState(null);
          const [error, setError] = React.useState(null);
          const [refreshing, setRefreshing] = React.useState(false);
          const [busy, setBusy] = React.useState(false);
          const [notice, setNotice] = React.useState(null);
          const [selected, setSelected] = React.useState(null);
          const [detail, setDetail] = React.useState(null);
          const [detailError, setDetailError] = React.useState(null);
          const [detailLoading, setDetailLoading] = React.useState(false);
          // 0.3.10：默认显示最近 20 轮，顶部可继续加载更早上下文
          const [detailTurns, setDetailTurns] = React.useState(30);
          // 0.3.2：默认不展开工具调用。真实总管家一轮会调十几次 steward_*，全部列出来会把
          // 总管家自己的答复挤到屏幕外，看起来像「总管家返回的内容丢了」。需要时勾选「显示工具调用」。
          const [showTools, setShowTools] = React.useState(false);
          const [outlineDraftText, setOutlineDraftText] = React.useState('');
          const [outlineDirty, setOutlineDirty] = React.useState(false);
          const [outlineSaving, setOutlineSaving] = React.useState(false);
          const [outlineDrafting, setOutlineDrafting] = React.useState(false);
          const [askText, setAskText] = React.useState('');
          const [askMode, setAskMode] = React.useState('queue');
          const [pickId, setPickId] = React.useState('');
          const [addId, setAddId] = React.useState('');
          const [catalog, setCatalog] = React.useState(null);
          const [catalogError, setCatalogError] = React.useState(null);
          const [targetModel, setTargetModel] = React.useState('');
          const [pendingAction, setPendingAction] = React.useState(null);
          const [answerDraft, setAnswerDraft] = React.useState({});
          const [answerBusy, setAnswerBusy] = React.useState({});
          const [cardBusy, setCardBusy] = React.useState(null);
          const [qr, setQr] = React.useState(null);
          const [shareResult, setShareResult] = React.useState(null);
          const [shareDraft, setShareDraft] = React.useState({ mode: 'view', ttl: '720', customTtl: '' });
          const [shareFormError, setShareFormError] = React.useState(null);
          const [shareOptionsOpen, setShareOptionsOpen] = React.useState(false);
          const [collapsed, setCollapsed] = React.useState({});
          const [renaming, setRenaming] = React.useState(false);
          const [renameDraft, setRenameDraft] = React.useState('');
          // ── 0.3 状态 ──
          // 0.3.4：布局选择（A/B/C）换成三个并行标签页：summary / list / chat。
          // 占用原来的 state 槽位，测试注入的状态索引不受影响。
          // 0.3.10：面板默认打开总管家对话页
          const [tab, writeTab] = React.useState('chat');

          const [moreOpen, setMoreOpen] = React.useState(false);
          const [conn, setConn] = React.useState('polling');
          const [access, setAccess] = React.useState({ mode: 'owner', sessionMode: 'owner', readOnly: false, expiresAt: null, warnings: [], reason: null });
          const [expandedBlocks, setExpandedBlocks] = React.useState({});
          const [optimistic, setOptimistic] = React.useState({});
          const [overviewHtml, setOverviewHtml] = React.useState(null);
          const [overviewBusy, setOverviewBusy] = React.useState(false);
          const [shareError, setShareError] = React.useState(null);
          const [shareDiagCopied, setShareDiagCopied] = React.useState(false);
          const [touchedSessions, setTouchedSessions] = React.useState({});
          const [answerNotice, setAnswerNotice] = React.useState({});
          // 0.3.3：头像编辑（追加在既有槽位之后，测试按槽位注入的状态索引保持不变）
          const [avatarDraft, setAvatarDraft] = React.useState('');
          const [avatarBusy, setAvatarBusy] = React.useState(false);
          const [avatarError, setAvatarError] = React.useState(null);
          // 0.3.4：当前高亮的轮次小方块（点击跳转）
          const [activeTurn, setActiveTurn] = React.useState('');
          // 0.3.7：常用会话汇总（模型生成的表格）+ 侧栏折叠（窄屏/手动收起）
          const [summary, setSummary] = React.useState(null);
          const [summaryBusy, setSummaryBusy] = React.useState(false);
          const [summaryError, setSummaryError] = React.useState(null);
          const [sideCollapsed, setSideCollapsed] = React.useState(false);
          // 0.3.8：总管家有新回复时侧栏条目亮小红点（看过后熄灭）
          const [unreadSteward, setUnreadSteward] = React.useState(false);

          const aliveRef = React.useRef(true);
          const selectedRef = React.useRef(null);
          const detailSeqRef = React.useRef(0);
          const dirtyRef = React.useRef(false);
          const dirtyVersionRef = React.useRef(0);
          const refreshBusyRef = React.useRef(false);
          const busyRef = React.useRef(false);
          const detailQueryRef = React.useRef({ turns: 30, includeTools: false });
          const cursorRef = React.useRef('');
          const snapshotRef = React.useRef(null);
          const connRef = React.useRef('polling');
          const accessRef = React.useRef(access);
          const selectedRowRef = React.useRef(null);
          const detailTurnsRef = React.useRef(30);
          const showToolsRef = React.useRef(false);
          // 0.3.8：对话滚动定位 + 侧栏未读
          const chatBodyRef = React.useRef(null);
          const chatStickRef = React.useRef(true);
          const chatForceRef = React.useRef(false);
          const seenRepliesRef = React.useRef(null);
          if (seenRepliesRef.current === null) seenRepliesRef.current = seenRepliesMap();
          const tabRef = React.useRef('chat');
          tabRef.current = tab;
          const stewardCheckRef = React.useRef({ checking: false, checked: false, sid: null, updated: null });
          // 0.3.9：最近一次生成的总览图（路径 / 格式），用于一键打开与打开所在文件夹（放 ref，不占 state 槽位）
          const overviewImageRef = React.useRef(null);
          // 0.3.10：加载更早上下文前的滚动位置；首次自动选中总管家是否已完成（放 ref，不占 state 槽位）
          const chatOlderRef = React.useRef(null);
          const autoSelectedRef = React.useRef(false);
          // 0.3.10：滚动高亮的当前轮次 key（避免每次滚动都 setState）
          const activeTurnRef = React.useRef('');
          // 0.3.13：自动生成开关保存中（放 ref，不占 state 槽位，避免影响既有槽位索引）
          const generationSaving = React.useRef(false);
          // 0.4.0：飞书分享（新增状态一律追加在既有槽位之后，避免影响测试里的固定索引）
          const [feishuAppIdDraft, setFeishuAppIdDraft] = React.useState(null);
          const [feishuSecretDraft, setFeishuSecretDraft] = React.useState('');
          const [feishuDomainDraft, setFeishuDomainDraft] = React.useState(null);
          const [feishuError, setFeishuError] = React.useState(null);
          connRef.current = conn;
          accessRef.current = access;
          showToolsRef.current = showTools;
          detailTurnsRef.current = detailTurns;
          // 选中会话的最新行（用于「被移除时」判断选中态是否指向它）
          selectedRowRef.current = selected !== null && snapshot && Array.isArray(snapshot.rows)
            ? (findRowInSnapshot(snapshot.rows, selected) || {}).row || null
            : null;
          // 0.3.10：把「面板是否正在看总管家对话」同步给模块级未读轮询
          const liveSnap = snapshotRef.current || snapshot;
          const liveSid = liveSnap && liveSnap.stewardId ? String(liveSnap.stewardId) : '';
          sidebarView.sid = liveSid || null;
          sidebarView.viewing = Boolean(liveSid) && selectedRef.current === liveSid && tabRef.current === 'chat';

          // ── 数据加载 ──

          /**
           * 拉快照（FR-7 增量优先）：
           * - 首次 / 手动刷新 / 游标失效（force）→ 不带 since，拿全量 rows；
           * - 轮询 / 流恢复 → 带 since:<cursor>，拿 items + removed，客户端按 key merge；
           * - 旧数据保留：失败不覆盖 snapshot。
           */
          const refresh = React.useCallback(async (options) => {
            const opts = options && typeof options === 'object' ? options : {};
            const force = opts.force === true;
            const since = !force && cursorRef.current ? cursorRef.current : '';
            if (refreshBusyRef.current) return { ok: false, skipped: true };
            refreshBusyRef.current = true;
            if (aliveRef.current && !opts.silent) setRefreshing(true);
            try {
              const value = await timedRead('snapshot', since ? { since } : {}, 7500);
              if (!aliveRef.current||value?.superseded) return { ok: false, skipped: true };
              const isDelta = value && !Array.isArray(value.rows) && (Array.isArray(value.items) || Array.isArray(value.removed));
              const looksFull = value && Array.isArray(value.rows);
              if (!isDelta && !looksFull) {
                setError('快照格式不对');
                return { ok: false };
              }
              if (typeof value.cursor === 'string') cursorRef.current = value.cursor;
              const prev = snapshotRef.current;
              const prevRows = prev && Array.isArray(prev.rows) ? prev.rows : [];
              const next = mergeSnapshot(prev, value,accessRef.current?.mode==='owner');
              const nextRows = Array.isArray(next.rows) ? next.rows : [];
              snapshotRef.current = next;
              setSnapshot(next);
              setError(null);
              // 服务端的增量 removed 或全量里消失的会话：清理折叠态 / 选中态，选中项被移除时自动选中下一条（FR-9 / FR-28）
              const nextIds = new Set(nextRows.map((row) => row && row.sessionId));
              const prevIds = new Set(prevRows.map((row) => row && row.sessionId));
              const gone = [];
              for (const id of prevIds) if (!nextIds.has(id)) gone.push(id);
              for (const id of Array.isArray(value.removed) ? value.removed : []) if (!gone.includes(id)) gone.push(id);
              if (gone.length > 0) {
                const goneSet = new Set(gone);
                setCollapsed((state) => {
                  const copy = { ...state };
                  for (const id of gone) delete copy[id];
                  return copy;
                });
                const current = selectedRef.current;
                if (current !== null && goneSet.has(current)) {
                  // 优先用「移除前那份列表」的顺序挑下一条
                  const fallbackRows = prevIds.has(current) ? prevRows : nextRows;
                  const nextId = pickNextSelected(fallbackRows, current, nextRows);
                  if (nextId === null) {
                    backToListRef.current();
                  } else if (selectedRowRef.current && selectedRowRef.current.sessionId === current) {
                    selectedRef.current = nextId;
                    setSelected(nextId);
                    detailSeqRef.current += 1;
                    setDetail(null);
                    setDetailError(null);
                    setDetailLoading(true);
                    void loadDetail(nextId, { turns: detailTurnsRef.current, includeTools: false });
                  }
                }
              }
              return { ok: true, value };
            } catch (err) {
              // 保留旧 snapshot；没有旧数据时由渲染层显示整页错误 + 重试
              if (aliveRef.current) setError(errorMessage(err));
              return { ok: false, error: err };
            } finally {
              refreshBusyRef.current = false;
              if (aliveRef.current && !opts.silent) setRefreshing(false);
            }
          }, []); // loadDetail 在后面声明；它本身是稳定引用，这里不放进依赖数组避免 TDZ

          const loadCatalog = React.useCallback(async () => {
            try {
              const value = await call('model.catalog');
              if (!aliveRef.current) return;
              setCatalog(value && typeof value === 'object' ? value : { groups: [] });
              setCatalogError(null);
            } catch (err) {
              if (aliveRef.current) setCatalogError(errorMessage(err));
            }
          }, []);

          // 把 detail 里的待答提问与上一次记录比对：某条 previously continued 的提问现在不在 continued 了
          // → 说明另一端（原生界面）先答上了，或这一轮结束了 → 自动收卡并提示「已在原生界面回答」（FR-23）。
          const noteQuestionsGone = React.useCallback((sessionId, nextDetail) => {
            const key = 'q:' + sessionId;
            const list = nextDetail && Array.isArray(nextDetail.attention) ? nextDetail.attention : [];
            const continuedIds = new Set(
              list.filter((item) => item && item.kind === 'question' && item.state === 'continued' && item.callId).map((item) => String(item.callId)),
            );
            setTouchedSessions((prev) => {
              const old = Array.isArray(prev[key]) ? prev[key] : [];
              const gone = old.filter((id) => !continuedIds.has(id));
              if (gone.length > 0) {
                setAnswerNotice((n) => {
                  const copy = { ...n };
                  for (const id of gone) copy[id] = 'answered-elsewhere';
                  return copy;
                });
                setAnswerDraft((d) => {
                  const copy = { ...d };
                  for (const id of gone) delete copy[id];
                  return copy;
                });
              }
              return { ...prev, [key]: Array.from(continuedIds) };
            });
          }, []);

          const loadDetail = React.useCallback(async (sessionId, options) => {
            const opts = options || {};
            const turns = typeof opts.turns === 'number' ? opts.turns : detailQueryRef.current.turns;
            const includeTools = typeof opts.includeTools === 'boolean' ? opts.includeTools : detailQueryRef.current.includeTools;
            const previous = detailQueryRef.current;
            if(opts.silent && previous.pending && previous.sessionId===sessionId && previous.turns===turns && previous.includeTools===includeTools)return;
            const revision = opts.silent && previous.sessionId===sessionId && previous.turns===turns && previous.includeTools===includeTools ? previous.revision : null;
            const seq = ++detailSeqRef.current;
            detailQueryRef.current = { sessionId, turns, includeTools, revision, pending:true };
            if (!opts.silent && aliveRef.current) setDetailLoading(true);
            try {
              const value = await timedRead('detail', { sessionId, turns, includeTools, ...(revision?{revision}:{}) }, 12000);
              if (!aliveRef.current || seq !== detailSeqRef.current || selectedRef.current !== sessionId) return;
              if(value?.unchanged) return;
              detailQueryRef.current.revision=value?.revision;
              setDetail(value && typeof value === 'object' ? value : null);
              setDetailError(null);
              noteQuestionsGone(sessionId, value);
              noteStewardDetail(sessionId, value);
              // 只有用户没在编辑提纲时，才用服务端已存提纲刷新草稿
              if (!dirtyRef.current) {
                const stored = value && value.outline && value.outline.outline !== undefined ? value.outline.outline : '';
                setOutlineDraftText(stored === null || stored === undefined ? '' : String(stored));
                setOutlineDirty(false);
              }
            } catch (err) {
              if (!aliveRef.current || seq !== detailSeqRef.current || selectedRef.current !== sessionId) return;
              chatOlderRef.current=null;
              setDetailError(errorMessage(err));
              setDetail((prev) => (prev && prev.sessionId === sessionId ? prev : null));
            } finally {
              if(seq===detailSeqRef.current)detailQueryRef.current.pending=false;
              if (aliveRef.current && seq === detailSeqRef.current) setDetailLoading(false);
            }
          }, [noteQuestionsGone]);

          const reloadDetail = React.useCallback((silent) => {
            const sid = selectedRef.current;
            if (sid === null) return;
            void loadDetail(sid, { silent: Boolean(silent) });
          }, [loadDetail]);

          // ── 0.3.8：对话滚动定位 ──

          // 0.7.1：仅当滚动区有溢出且用户离开底部（阅读中间）时显示圆形「回到底部」按钮。
          // 把滚动容器的高度/位置探测收敛到这一处，onScroll、内容更新、跳转后都能一致刷新显隐。
          const syncToBottom = (el) => {
            const visible = Boolean(el && el.scrollHeight > el.clientHeight + 1 && !isChatAtBottom(el, CHAT_BOTTOM_THRESHOLD));
            if (showToBottomRef.current === visible) return;
            showToBottomRef.current = visible;
            setShowToBottom(visible);
          };

          const returnToBottom = () => {
            const el = chatBodyRef.current;
            chatStickRef.current = true;
            chatForceRef.current = false;
            if (el) {
              el.scrollTop = el.scrollHeight;
              syncToBottom(el);
            } else {
              showToBottomRef.current = false;
              setShowToBottom(false);
            }
            const latest = lastTurnFromScroll(el || null);
            if (latest) {
              activeTurnRef.current = latest;
              setActiveTurn(latest);
            }
          };

          const scrollChatToBottom = () => {
            const el = chatBodyRef.current;
            chatStickRef.current = true;
            if (el) {
              el.scrollTop = el.scrollHeight;
              chatForceRef.current = false;
            }
            syncToBottom(el || null);
            const latest = lastTurnFromScroll(el || null);
            if (latest) {
              activeTurnRef.current = latest;
              setActiveTurn(latest);
            }
          };

          const onChatScroll = (event) => {
            const el = chatBodyRef.current || (event && (event.currentTarget || event.target)) || null;
            if (!el) return;
            // 用户自己滚动时更新「是否在底部」；管家新回复只在 stick=true 时跟随下滚
            chatStickRef.current = isChatAtBottom(el, CHAT_BOTTOM_THRESHOLD);
            syncToBottom(el);
            // 0.3.10：轮次定位索引随滚动高亮当前轮，不再固定在点击时选中的那一轮
            if(el.scrollTop<=2 && el.scrollHeight>el.clientHeight && !detailLoading && hasMoreTurns && !chatOlderRef.current && !chatForceRef.current) loadMoreTurns();
            // 参照 DSH：跟尾（贴底）时高亮最新一轮；离开底部后用阅读线定位当前轮
            const activeKey = chatStickRef.current ? lastTurnFromScroll(el) : activeTurnFromScroll(el, chatReadingThreshold(el));
            if (activeKey && activeKey !== activeTurnRef.current) {
              activeTurnRef.current = activeKey;
              setActiveTurn(activeKey);
            }
          };

          // ── 0.3.8：侧栏小红点——管家有新回复且用户没在看管家对话时亮起 ──

          const checkStewardUnread = React.useCallback(async () => {
            // 0.3.10：未读检查统一走模块级 refreshSidebarUnread（与宿主侧栏轮询共用、自动去重）
            await refreshSidebarUnread();
          }, []);

          // detail 回来时更新总管家的已读签名：正在看管家对话 → 记已读并熄灯；
          // 没在看 → 有新签名就亮红点（首次只记基线）。
          const noteStewardDetail = (sessionId, detailValue) => {
            const snap = snapshotRef.current;
            const sid = snap && snap.stewardId ? snap.stewardId : null;
            if (!sid || sessionId !== sid) return;
            const sig = lastAssistantSignature(detailValue);
            if (!sig) return;
            const viewingChat = selectedRef.current === sid && tabRef.current === 'chat';
            if (viewingChat) {
              if (seenRepliesRef.current[sid] !== sig) {
                seenRepliesRef.current = rememberSeenReply(sid, sig);
              }
              // 让下一次未读检查重新按最新签名判断
              sidebarCheck.checked = false;
              sidebarCheck.sid = null;
              sidebarCheck.updated = null;
              setIconUnread(false);
              setUnreadSteward(false);
              return;
            }
            const state = stewardUnreadState(seenRepliesMap()[sid] || '', sig);
            if (state === 'baseline') {
              seenRepliesRef.current = rememberSeenReply(sid, sig);
            } else if (state === 'unread') {
              setIconUnread(true);
              setUnreadSteward(true);
            }
          };

          // 用户主动切到管家对话（点侧栏条目 / 点「对话」标签）时立刻熄灯；
          // 若手上已有管家详情，同时把当前回复记成已读，避免下一次检查又亮起来。
          const markStewardSeen = () => {
            const snap = snapshotRef.current || snapshot;
            const sid = snap && snap.stewardId ? snap.stewardId : null;
            if (!sid) return;
            setIconUnread(false);
            setUnreadSteward(false);
            if (detail && detail.sessionId === sid) {
              const sig = lastAssistantSignature(detail);
              if (sig) {
                seenRepliesRef.current = rememberSeenReply(sid, sig);
              }
            }
          };

          // 定期检查总管家是否有新回复（仅在没看管家对话时轮询）
          React.useEffect(() => {
            void checkStewardUnread();
            const timer = setInterval(() => {
              if (typeof document !== 'undefined' && document.hidden) return;
              void checkStewardUnread();
            }, REFRESH_MS);
            return () => clearInterval(timer);
          }, [checkStewardUnread]);

          // 0.3.10：面板内红点跟随模块级未读状态（宿主侧栏轮询在面板没打开时也在跑）
          React.useEffect(() => {
            const onUnread = (value) => setUnreadSteward(Boolean(value));
            iconUnread.listeners.add(onUnread);
            setUnreadSteward(iconUnread.value);
            return () => {
              iconUnread.listeners.delete(onUnread);
              sidebarView.viewing = false;
            };
          }, []);

          // 首次加载 → 权限探测 → 实时通道（steward Remote stream）→ 不可用时降级为 ≤2s 增量轮询
          React.useEffect(() => {
            aliveRef.current = true;
            let stopped = false;
            let streamAbort = null;
            const timers = [];
            void detectAccess().then((value) => {
              if (stopped || !aliveRef.current) return;
              accessRef.current = value;
              setAccess(value);
            });
            void refresh({ force: true });
            void loadCatalog();
            const tick = (silent) => {
              if (typeof document !== 'undefined' && document.hidden) return;
              void refresh(Object.assign({ force: false }, silent ? { silent: true } : {}));
              if (selectedRef.current !== null) void loadDetail(selectedRef.current, { turns: detailTurnsRef.current, includeTools: showToolsRef.current, silent: true });
            };
            const onVisible = () => { if (typeof document === 'undefined' || !document.hidden) tick(false); };
            if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);

            const startPolling = () => {
              const timer = setInterval(() => {
                if (connRef.current === 'live') return;
                tick(true);
              }, REFRESH_MS);
              timers.push(timer);
            };
            const setConnState = (state) => {
              if (connRef.current === state) return;
              connRef.current = state;
              if (aliveRef.current) setConn(state);
            };

            const startStream = async () => {
              if (stopped) return;
              streamAbort = new AbortController();
              let streamed = null;
              try {
                streamed = openFollowStream(cursorRef.current || '', streamAbort.signal);
              } catch (_err) { streamed = null; }
              if (!streamed) {
                setConnState('polling');
                return;
              }
              try {
                for await (const raw of streamed) {
                  if (stopped) break;
                  const frame = raw && raw.value && typeof raw.value === 'object' && raw.value.type === undefined
                    ? raw.value
                    : raw;
                  const kind = frame && frame.type;
                  if (kind === 'error') throw new Error((frame.error && frame.error.message) || 'stream error');
                  const payload = frame && frame.type !== undefined && Object.prototype.hasOwnProperty.call(frame, 'value')
                    ? frame.value
                    : frame;
                  if (payload && typeof payload === 'object') {
                    let detailReloaded = false;
                    if (typeof payload.cursor === 'string') cursorRef.current = payload.cursor;
                    const prev = snapshotRef.current;
                    const next = mergeSnapshot(prev, payload,accessRef.current?.mode==='owner');
                    snapshotRef.current = next;
                    if (aliveRef.current) {
                      setSnapshot(next);
                      setError(null);
                    }
                    const prevRows = prev && Array.isArray(prev.rows) ? prev.rows : [];
                    const nextRows = Array.isArray(next.rows) ? next.rows : [];
                    const nextIds = new Set(nextRows.map((row) => row && row.sessionId));
                    for (const id of Array.isArray(payload.removed) ? payload.removed : []) {
                      setCollapsed((state) => {
                        if (!state[id]) return state;
                        const copy = { ...state };
                        delete copy[id];
                        return copy;
                      });
                      if (selectedRef.current === id) {
                        const nextId = pickNextSelected(prevRows, id, nextRows);
                        if (nextId === null) backToListRef.current();
                        else {
                          selectedRef.current = nextId;
                          setSelected(nextId);
                          detailSeqRef.current += 1;
                          setDetail(null);
                          setDetailLoading(true);
                          void loadDetail(nextId, { turns: detailTurnsRef.current, includeTools: showToolsRef.current });
                          detailReloaded = true;
                        }
                      }
                    }
                    void nextIds;
                    // 0.3.2：实时流只推送列表快照，不推详情。选中会话的详情（总管家回复、子会话往来卡片、
                    // 待拍板）必须在每次快照合并后静默重读，否则实时模式下一直显示进入时的旧内容。
                    if (!detailReloaded && selectedRef.current !== null) {
                      void loadDetail(selectedRef.current, {
                        turns: detailTurnsRef.current,
                        includeTools: showToolsRef.current,
                        silent: true,
                      });
                    }
                  }
                  setConnState('live');
                }
                if (stopped) return;
                // 流正常结束/断开：标注重连并退回增量轮询，随后重试订阅
                setConnState('reconnecting');
                void refresh({ force: false, silent: true });
                const retry = setTimeout(() => { void startStream(); }, STREAM_RETRY_MS);
                timers.push(retry);
              } catch (_err) {
                if (stopped) return;
                setConnState('polling');
                const retry = setTimeout(() => { if (!stopped) void startStream(); }, STREAM_RETRY_MS);
                timers.push(retry);
              }
            };

            startPolling();
            void startStream();
            return () => {
              stopped = true;
              aliveRef.current = false;
              try { streamAbort?.abort(); } catch (_err) { /* ignore */ }
              for (const timer of timers) { clearInterval(timer); clearTimeout(timer); }
              if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
            };
          }, [refresh, loadDetail, loadCatalog]);

          // 选中会话的行被移除（或从列表消失）后的兜底：清理折叠/草稿，自动选中下一条，无下一条回空态
          React.useEffect(() => {
            if (selected === null) return;
            const list = snapshot && Array.isArray(snapshot.rows) ? snapshot.rows : null;
            if (!list) return;
            const hit = findRowInSnapshot(list, selected);
            if (hit) return;
            const prevList = previousRowsRef.current || list;
            setCollapsed((state) => {
              if (!state[selected]) return state;
              const copy = { ...state };
              delete copy[selected];
              return copy;
            });
            dropAnswerDraftBySession(selected);
            const nextId = pickNextSelected(prevList, selected, list);
            if (nextId === null) backToListRef.current();
            else selectSession(nextId);
          }, [snapshot, selected]);

          // 记录上一份 top-level rows，用于兜底选下一条（移除前的顺序）
          const previousRowsRef = React.useRef([]);
          React.useEffect(() => {
            const list = snapshot && Array.isArray(snapshot.rows) ? snapshot.rows : null;
            if (list) previousRowsRef.current = list;
          }, [snapshot]);

          // 选中的会话换了以后，保证模型下拉框的选中值还在目录里
          React.useEffect(() => {
            const options = modelOptionsFromCatalog(catalog);
            if (options.some((option) => option.value === targetModel)) return;
            const found = findRowInSnapshot(snapshot && snapshot.rows, selected);
            const current = found && found.row && found.row.model ? found.row.model : null;
            let next = '';
            if (current) {
              const hit = options.find((option) => option.provider === current.provider && option.model === current.model);
              if (hit) next = hit.value;
            }
            if (next === '' && catalog && catalog.default && typeof catalog.default === 'object') {
              const hit = options.find((option) => option.provider === catalog.default.provider && option.model === catalog.default.model);
              if (hit) next = hit.value;
            }
            if (next === '' && options.length > 0) next = options[0].value;
            if (next !== targetModel) setTargetModel(next);
          }, [selected, snapshot, catalog, targetModel]);

          // ── 通用写操作包装：busy 防重复；成功/失败都落到 notice；不碰输入草稿 ──

          const run = React.useCallback(async (fn, okMessage, failPrefix) => {
            if (busyRef.current) return { ok: false, skipped: true };
            busyRef.current = true;
            setBusy(true);
            setNotice(null);
            try {
              const value = await fn();
              if (aliveRef.current) {
                const raw = typeof okMessage === 'function' ? okMessage(value) : (okMessage || t('ok'));
                const normalized = raw && typeof raw === 'object' ? raw : { tone: 'success', text: String(raw) };
                setNotice({ tone: normalized.tone || 'success', text: String(normalized.text || t('ok')) });
              }
              return { ok: true, value };
            } catch (err) {
              if (aliveRef.current) setNotice({ tone: 'error', text: (typeof failPrefix === 'string' ? failPrefix : '') + errorMessage(err) });
              return { ok: false, error: err };
            } finally {
              busyRef.current = false;
              if (aliveRef.current) setBusy(false);
            }
          }, []);

          const applySnapshot = (value) => {
            if (value && Array.isArray(value.rows)) {
              snapshotRef.current = value;
              if (typeof value.cursor === 'string') cursorRef.current = value.cursor;
              setSnapshot(value);
            }
          };

          // ── 选会话 / 返回列表 ──

          const resetOutlineEditing = () => {
            dirtyVersionRef.current += 1;
            dirtyRef.current = false;
            setOutlineDirty(false);
            setOutlineDraftText('');
          };

          const selectSession = (sessionId) => {
            if (sessionId === null || sessionId === undefined) return;
            autoSelectedRef.current = true;
            // 0.3.4：点卡片总是切到对话标签页（即使点的就是当前选中的那一条）
            // 0.3.8：切换会话后对话滚动到底部（跳过了中间阅读位置）
            chatForceRef.current = true;
            chatStickRef.current = true;
            showToBottomRef.current = false;
            setShowToBottom(false);
            setTab('chat');
            if (selectedRef.current === sessionId) {
              // 点的就是当前选中的会话：仍在看管家对话 → 标记已读、熄灭红点
              const snap = snapshotRef.current || snapshot;
              if (snap && snap.stewardId === sessionId) markStewardSeen();
              scrollChatToBottom();
              return;
            }
            setInterrupt(false); setSearchModel('');
            selectedRef.current = sessionId;
            setSelected(sessionId);
            const snapNow = snapshotRef.current || snapshot;
            if (snapNow && snapNow.stewardId === sessionId) markStewardSeen();
            activeTurnRef.current = '';
            setActiveTurn('');
            showToBottomRef.current = false;
            setShowToBottom(false);
            detailSeqRef.current += 1;
            detailQueryRef.current = { turns: 30, includeTools: false };
            setDetail(null);
            setDetailError(null);
            setDetailLoading(true);
            setDetailTurns(30);
            setShowTools(false);
            resetOutlineEditing();
            setRenaming(false);
            setRenameDraft('');
            setAnswerDraft({});
            setNotice(null);
            void loadDetail(sessionId, { turns: 30, includeTools: false });
          };

          // Only an explicit click in the owner's list navigates away from the panel.
          // A child catalog entry carries a direct-parent address; external workers have no DSH session.
          const cancelListNavigation = () => {
            const active = listNavigationRef.current;
            if (!active) return;
            listNavigationRef.current = null;
            active.abort();
            setNotice(old => old?.text === t('nativeOpening') ? null : old);
          };
          const setTab = (next) => { cancelListNavigation(); writeTab(next); };
          const nativeListTarget = (row) => {
            const sid = row.sessionId;
            if (typeof sid !== 'string' || !sid.trim()) return null;
            if (!('parentId' in row)) return sid;
            // Missing/retained/external entries are for display only. Do not navigate on a guessed address.
            if (row.statePending || !['one-shot','continuable'].includes(row.childMode)
              || typeof row.parentId !== 'string' || !row.parentId.trim() || row.parentId === sid) return null;
            return {parentSessionId:row.parentId, childSessionId:sid, mode:row.childMode};
          };
          const openNativeListTarget = async (target, sid, intent) => {
            const services = nativeList;
            if (!services) return 'nativeFallback';
            const {workspace, sessions, workspaces, current, layout} = services;
            const parentId = typeof target === 'string' ? null : target.parentSessionId;
            const eligibility = () => {
              const dirs = workspaces.list.getSnapshot();
              if (dirs.phase !== 'ready' || dirs.state !== 'idle' || !Array.isArray(dirs.archivedSessionIds)) return 'nativeUnknown';
              if (dirs.archivedSessionIds.includes(sid) || (parentId && dirs.archivedSessionIds.includes(parentId))) return 'nativeArchived';
              const catalog = sessions.list.getSnapshot();
              if (catalog.phase !== 'ready' || (typeof target === 'string'
                && (!catalog.ids?.includes(sid) || catalog.byId?.[sid]?.id !== sid))) return 'nativeUnknown';
              return null;
            };
            let navigation;
            try {
              navigation = layout.beginNavigation();
              const signal = AbortSignal.any([navigation, intent.signal, AbortSignal.timeout(8000)]);
              const denied = eligibility();
              if (denied) return denied;
              setNotice({tone:'info', text:t('nativeOpening')});
              // The void openSession method provides no load receipt. Borrow exact existing history,
              // without creating an Agent or a Session, until the native view has taken ownership.
              return await sessions.using(target, {source:'workspaceOperation',signal}, (ref) => {
                if (navigation.aborted || intent.signal.aborted || nativeList !== services || !localOrchestrationOwner(accessRef.current)) return null;
                signal.throwIfAborted();
                const changed = eligibility();
                if (changed) return changed;
                if (ref.sessionId !== sid || ref.binding.sessionId !== sid) return 'nativeUnknown';
                const state = ref.binding.session.getSnapshot();
                if (state.openState !== 'open') return 'nativeFallback';
                if (state.blank !== false) return 'nativeEmpty';
                // The Workspace service owns the switch. Do not close the Steward panel separately.
                setNotice(null);
                try {
                  workspace.openSession(target);
                  if (current.getSnapshot().key === sid && layout.panelInfo.getSnapshot().activePanelId === null) return null;
                } catch (_error) { /* a partial switch is still a failed navigation */ }
                // A missing/wrong main binding is not success. Restore the panel, not a new Session.
                if (layout.panelInfo.getSnapshot().activePanelId === null) layout.selectPanel(PANEL_ID);
                return 'nativeFallback';
              });
            } catch (_error) {
              return navigation?.aborted || intent.signal.aborted || nativeList !== services ? null : 'nativeFallback';
            }
          };
          const listAction = (row) => {
            const sid = row.sessionId;
            const valid = typeof sid === 'string' && sid.trim().length > 0;
            const owner = localOrchestrationOwner(access);
            const target = nativeListTarget(row);
            const native = owner && nativeList !== null && target !== null;
            const label = t(native ? 'nativeOpen' : 'panelChat') + ' · ' + String(row.display || row.alias || row.title || row.label || sid || '');
            return {
              title: label, 'aria-label': label, disabled: !valid,
              onClick: async () => {
                if (!valid) return;
                cancelListNavigation();
                if (!(native && localOrchestrationOwner(accessRef.current))) {
                  selectSession(sid);
                  if (owner && localOrchestrationOwner(accessRef.current)) setNotice({tone:'warn', text:t('nativeFallback')});
                  return;
                }
                const intent = new AbortController();
                listNavigationRef.current = intent;
                const failure = await openNativeListTarget(target, sid, intent);
                if (listNavigationRef.current !== intent || intent.signal.aborted) return;
                listNavigationRef.current = null;
                if (!localOrchestrationOwner(accessRef.current)) return;
                if (!failure) {
                  setNotice(old => old?.text === t('nativeOpening') ? null : old);
                  return;
                }
                selectSession(sid);
                setNotice({tone:'warn', text:t(failure)});
              },
            };
          };
          const panelChatButton = row => localOrchestrationOwner(access) && nativeAvailable() && nativeListTarget(row) !== null ? h('button', {
            type: 'button', className: 'stw-btn', 'data-panel-session': row.sessionId,
            'aria-label': t('panelChat') + ' · ' + String(row.display || row.alias || row.title || row.label || row.sessionId),
            onClick: () => selectSession(row.sessionId),
          }, t('panelChat')) : null;

          const backToList = () => {
            selectedRef.current = null;
            autoSelectedRef.current = true;
            detailSeqRef.current += 1;
            setSelected(null);
            setTab('list');
            activeTurnRef.current = '';
            setActiveTurn('');
            showToBottomRef.current = false;
            setShowToBottom(false);
            setDetail(null);
            setDetailError(null);
            setDetailLoading(false);
            resetOutlineEditing();
            setRenaming(false);
            setRenameDraft('');
            setAnswerDraft({});
          };
          // refresh/流回调里用，避免闭包拿旧引用
          const backToListRef = React.useRef(backToList);
          backToListRef.current = backToList;

          // 0.3.10：打开面板默认进入总管家的对话页——snapshot 首次到达后自动选中总管家。
          // 只在用户还没主动选过会话、仍停在对话页时做一次；用户切到别处或选了别的会话就不再拉回。
          React.useEffect(() => {
            const snap = snapshotRef.current || snapshot;
            const sid = autoStewardSelection(snap, selectedRef.current, tabRef.current, autoSelectedRef.current);
            if (!sid) return;
            autoSelectedRef.current = true;
            selectSession(sid);
          }, [snapshot, tab]);

          // 0.3.7：常用会话汇总——调用 summary op，由模型生成每个会话的
          // 「大致情况 / 待拍板 / 待验收」三列，不用脚本模板拼内容。
          const generateSummary = async (force=false) => {
            if (summaryBusy) return;
            setSummaryBusy(true);
            setSummaryError(null);
            try {
              const receipt = await call('summary.enqueue', {force:force===true});
              if (aliveRef.current) setNotice({tone:'success',text:receipt.message});
              // This timer only tracks the summary button; it never holds the chat/send path.
              if (receipt?.id && localOrchestrationOwner(access)) {
                const summaryUntil=Date.now()+345000;
                for (let n=0;Date.now()<summaryUntil && aliveRef.current;n++) {
                  await new Promise(done=>setTimeout(done,n<5?2000:5000));
                  if (!aliveRef.current || globalThis.__DSH_LIVESHARE_VIEWER__) return;
                  const status=await call('summary.status',{});
                  if(!aliveRef.current || status?.id!==receipt.id) return;
                  if(status.status==='queued')continue;
                  if(status.status==='failed'||status.status==='unknown')setSummaryError((status.message||'后台汇总未确认完成')+'。保留上次结果；未自动重试。');
                  else setNotice({tone:'success',text:'后台汇总已完成，可在摘要页查看。'+(['not-sent','unknown'].includes(status.delivery)?'飞书投递未确认。':'')});
                  break;
                }
              }
            } catch (err) {
              if (!aliveRef.current) return;
              setSummaryError(errorMessage(err));
              setNotice({ tone: 'error', text: t('summaryFailed') + errorMessage(err) });
            } finally {
              if (aliveRef.current) setSummaryBusy(false);
            }
          };

          const saveGeneration = async (kind, patch) => {
            if (generationSaving.current || access.readOnly || busy) return;
            generationSaving.current = true;
            try {
              await run(async () => {
                const value = kind === 'both'
                  ? await call('settings.autoDigest', patch)
                  : await call('settings.generation', { kind, ...patch });
                applySnapshot(value);
              }, t('autoDigestSaved'), t('autoDigestFail'));
            } finally {
              generationSaving.current = false;
            }
          };

          // ── 名单 / 建议 / 分享列表 ──

          const addWatch = async (rawId, clear) => {
            const sessionId = typeof rawId === 'string' ? rawId.trim() : '';
            if (sessionId === '') return;
            const res = await run(async () => {
              const value = await call('watch.add', { sessionId });
              applySnapshot(value);
              return value;
            }, t('watchAdded'));
            if (res.ok && clear) clear();
          };

          const dismissSuggestion = async (sessionId) => {
            await run(async () => {
              const value = await call('suggest.dismiss', { sessionId });
              applySnapshot(value);
            }, t('dismissed'));
          };

          const unwatch = async (sessionId) => {
            const res = await run(async () => {
              const value = await call('watch.remove', { sessionId });
              applySnapshot(value);
              return value;
            }, t('unwatchDone'));
            if (res.ok) {
              // FR-9 / FR-28：清理该会话的折叠态与草稿；若它是选中项 → 自动选中下一条（无下一条回空态）
              setCollapsed((state) => {
                if (!state[sessionId]) return state;
                const copy = { ...state };
                delete copy[sessionId];
                return copy;
              });
              dropAnswerDraftBySession(sessionId);
              if (selectedRef.current === sessionId) {
                const rowsNow = snapshotRef.current && Array.isArray(snapshotRef.current.rows) ? snapshotRef.current.rows : [];
                const nextId = pickNextSelected(rowsNow, sessionId, rowsNow.filter((row) => row && row.sessionId !== sessionId));
                if (nextId === null) backToList();
                else selectSession(nextId);
              }
            }
          };

          const dropAnswerDraftBySession = (sessionId) => {
            setAnswerDraft((prev) => {
              let changed = false;
              const next = { ...prev };
              for (const key of Object.keys(next)) {
                if (key.indexOf(sessionId + '::') === 0) { delete next[key]; changed = true; }
              }
              return changed ? next : prev;
            });
          };

          const togglePin = async (row) => {
            await run(async () => {
              const value = await call('watch.pin', { sessionId: row.sessionId });
              applySnapshot(value);
            }, row.pinned ? t('unpinDone') : t('pinDone'));
          };

          const saveRename = async (row) => {
            const sessionId = row.sessionId;
            const alias = typeof renameDraft === 'string' ? renameDraft.trim() : '';
            const res = await run(async () => {
              const value = await call('watch.rename', { sessionId, alias });
              applySnapshot(value);
              return value;
            }, t('renamed'));
            if (res.ok && selectedRef.current === sessionId) {
              setRenaming(false);
              setRenameDraft('');
            }
          };

          // 总览主形态：steward 自己的 HTML 页面（US-006 / FR-12）；PNG 仅作为可选导出。
          const openOverviewPage = async () => {
            if (overviewBusy) return;
            setOverviewBusy(true);
            setOverviewHtml(null);
            setNotice(null);
            try {
              const value = await call('overview', { viewer: access.mode === 'viewer', readOnly: access.readOnly });
              if (!aliveRef.current) return;
              if (value && typeof value.html === 'string') {
                setOverviewHtml(value.html);
                setOverviewBusy(false);
                // 新窗口里用 Blob 打开独立页面（不依赖 location；viewer 端也可用）
                try {
                  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof window !== 'undefined' && typeof window.open === 'function') {
                    const blob = new Blob([value.html], { type: 'text/html;charset=utf-8' });
                    const url = URL.createObjectURL(blob);
                    const opened = window.open(url, '_blank', 'noopener');
                    if (opened) {
                      setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_e) { /* ignore */ } }, 60000);
                      return;
                    }
                    URL.revokeObjectURL(url);
                  }
                } catch (_err) { /* 退回内嵌预览 */ }
                return;
              }
              setNotice({ tone: 'error', text: t('overviewFail') + t('unknown') });
            } catch (err) {
              if (aliveRef.current) setNotice({ tone: 'error', text: t('overviewFail') + errorMessage(err) });
            } finally {
              if (aliveRef.current) setOverviewBusy(false);
            }
          };

          const exportOverviewImage = async () => {
            await run(async () => {
              const value = await call('image.render', { format: 'png' });
              if (value && typeof value === 'object') {
                overviewImageRef.current = {
                  path: typeof value.path === 'string' ? value.path : '',
                  format: typeof value.format === 'string' ? value.format : '',
                  message: typeof value.message === 'string' ? value.message : '',
                };
              }
              return value;
            }, (value) => {
              const fallback = Boolean(value && value.format === 'html');
              return {
                tone: fallback ? 'warn' : 'success',
                text: value && value.message ? String(value.message) : t('ok'),
              };
            }, t('imageFail'));
          };

          // 0.3.9：一键打开最近一次总览图 / 打开所在文件夹（宿主 desktopFiles 不可用时退回 OS 命令）
          const lastOverviewRecord = () => {
            if (overviewImageRef.current && overviewImageRef.current.path) return overviewImageRef.current;
            const stored = snapshot && snapshot.settings && snapshot.settings.lastOverview;
            return stored && typeof stored === 'object' && typeof stored.path === 'string' && stored.path !== '' ? stored : null;
          };

          const openOverviewArtifact = async (action) => {
            const res = await run(async () => {
              const record = lastOverviewRecord();
              const value = await call('overview.open', { action, path: record ? record.path : '' });
              return value;
            }, (value) => ({ tone: 'success', text: t('overviewOpened') + (value && value.path ? '：' + String(value.path) : '') }), t('overviewOpenFail'));
            return res;
          };

          // ── 分享 ──

          const [shareQrPending,setShareQrPending]=React.useState(false);
          React.useEffect(()=>{
            if(tab!=='more'||access.mode!=='owner'||!snapshot?.stewardId)return;
            let current=true;const refresh=()=>call('share.qr',{action:'notice'}).then(value=>{if(current)setShareQrPending(value?.pending===true)}).catch(()=>{if(current)setShareQrPending(false)});
            refresh();const timer=setInterval(refresh,3500);return()=>{current=false;clearInterval(timer)};
          },[tab,access.mode,snapshot?.stewardId]);
          const loadQr = async (shareId,link) => {
            if (!shareId || !link || accessRef.current?.mode!=='owner') return;
            try {
              const value = await call('share.qr', { shareId });
              if (!aliveRef.current) return;
              if (value && isSafeQrSvg(value.qr)) {
                setQr({ link, svg: value.qr.trim() });
                setShareQrPending(false);
              } else {
                setNotice({ tone: 'error', text: t('qrMissing') });
              }
            } catch (err) {
              if (aliveRef.current) setNotice({ tone: 'error', text: errorMessage(err) || t('qrMissing') });
            }
          };

          const openShareOptions = () => {
            if (feishuState?.bound) setShareDraft(prev=>({...prev,channel:'feishu'}));
            setShareFormError(null);
            setShareOptionsOpen(true);
          };

          const submitShareOptions = () => {
            const choice = shareDraft.ttl;
            let ttlMinutes = null;
            if (choice === 'custom') {
              const raw = String(shareDraft.customTtl || '').trim();
              if (!/^\d+$/.test(raw)) { setShareFormError(t('shareTtlInvalid')); return; }
              const n = Number(raw);
              if (!Number.isInteger(n) || n < 1 || n > MAX_TTL) { setShareFormError(t('shareTtlInvalid')); return; }
              ttlMinutes = n;
            } else {
              ttlMinutes = Number(choice);
              if (!Number.isInteger(ttlMinutes) || ttlMinutes < 1 || ttlMinutes > MAX_TTL) { setShareFormError(t('shareTtlInvalid')); return; }
            }
            setShareFormError(null);
            setShareOptionsOpen(false);
            setPendingAction({ kind: 'share', mode: shareDraft.mode === 'write' ? 'write' : 'view', ttlMinutes });
          };

          const createShare = async (action) => {
            setShareError(null);
            setShareDiagCopied(false);
            const res = await run(async () => {
              // 真正的分享创建只在这里发生，而且必须由用户在确认弹层里点确认
              const created = await call('share.create', { sessionMode: action.mode, ttlMinutes: action.ttlMinutes });
              return created;
            }, (value) => ({ tone: 'success', text: value && value.message ? String(value.message) : t('shareCreated') }), '');
            if (!res.ok) {
              // US-001：诊断可读、可重试、可复制（阶段 / 错误码 / 底层信息 / 时间）
              setShareError({
                message: errorMessage(res.error),
                diagnostic: formatDiagnostic(res.error),
                mode: action.mode,
                ttlMinutes: action.ttlMinutes,
              });
              if (aliveRef.current) setNotice({ tone: 'error', text: t('shareCreateFail') + errorMessage(res.error) });
              return;
            }
            const value = res.value && typeof res.value === 'object' ? res.value : {};
            const caps = value.capabilities && typeof value.capabilities === 'object' ? value.capabilities : null;
            const warnings = Array.isArray(value.warnings) ? value.warnings.map((item) => String(item)) : [];
            if (warnings.length > 0 || (caps && caps.ok === false)) {
              setNotice({ tone: 'warn', text: t('shareWarnTitle') + (warnings.length > 0 ? warnings[0] : (caps && caps.error ? errorMessage(caps.error) : t('shareCapFail'))) });
            }
            setQr(null);
            setShareResult({
              link: typeof value.link === 'string' ? value.link : '',
              shareId: value.shareId === undefined || value.shareId === null ? '' : String(value.shareId),
              qr: typeof value.qr === 'string' ? value.qr : null,
              mode: action.mode,
              ttlMinutes: action.ttlMinutes,
              capabilities: caps,
              warnings,
            });
            if (value.snapshot && Array.isArray(value.snapshot.rows)) setSnapshot(value.snapshot);
            else void refresh();
          };

          const stopShare = async (action) => {
            const res = await run(async () => {
              const value = await call('share.stop', { shareId: action.shareId });
              applySnapshot(value);
              return value;
            }, t('shareStopped'));
            if (!res.ok) return;
            setShareResult((prev) => (prev && prev.shareId === action.shareId ? null : prev));
            setQr((prev) => (prev && action.link && prev.link === action.link ? null : prev));
          };

          // ── 0.4.0 飞书分享 / 绑定 ──

          const feishuState = snapshot && snapshot.feishu && typeof snapshot.feishu === 'object' ? snapshot.feishu : null;

          const feishuRun = async (fn, okText, failPrefix) => {
            const res = await run(async () => {
              const value = await fn();
              if (value && value.snapshot && Array.isArray(value.snapshot.rows)) {
                snapshotRef.current = value.snapshot;
                if (typeof value.snapshot.cursor === 'string') cursorRef.current = value.snapshot.cursor;
                setSnapshot(value.snapshot);
                delete value.snapshot;
              } else {
                void refresh();
              }
              return value;
            }, okText, failPrefix);
            if (!res.ok && aliveRef.current) setFeishuError(errorMessage(res.error) || String(res.error || ''));
            else if (res.ok && aliveRef.current) setFeishuError(null);
            return res;
          };

          const saveFeishu = async () => {
            const current = feishuState || {};
            const appId = feishuAppIdDraft === null ? String(current.appId || '') : String(feishuAppIdDraft);
            const domain = feishuDomainDraft === null ? String(current.domain || 'feishu') : String(feishuDomainDraft);
            if (appId.trim() === '') { setFeishuError(t('feishuAppId') + ' 不能为空'); return; }
            const secret = String(feishuSecretDraft || '').trim();
            const res = await feishuRun(
              () => call('feishu.configure', secret === '' ? { appId: appId.trim(), domain } : { appId: appId.trim(), domain, appSecret: secret }),
              (value) => (value && value.connectError
                ? t('feishuSaveFail') + String(value.connectError.message || '')
                : t('feishuSaved')),
              '',
            );
            if (res.ok && aliveRef.current) setFeishuSecretDraft('');
          };

          const reconnectFeishu = async () => {
            await feishuRun(() => call('feishu.connect'), t('feishuSaved'), t('feishuSaveFail'));
          };

          const disconnectFeishu = async () => {
            await feishuRun(() => call('feishu.disconnect'), t('feishuStopped'), t('feishuSaveFail'));
          };

          const generateFeishuBindCode = async () => {
            const res = await feishuRun(() => call('feishu.bindCode'), t('feishuBindGenerated'), t('feishuBindFail'));
            if (res.ok && aliveRef.current) void refresh();
          };

          const startFeishuQr = async () => {
            const domain = feishuDomainDraft === null
              ? String((feishuState && feishuState.domain) || 'feishu')
              : String(feishuDomainDraft);
            await feishuRun(() => call('feishu.qr.start', { domain }), t('feishuQrScanHint'), t('feishuQrFailed'));
          };

          const cancelFeishuQr = async () => {
            await feishuRun(() => call('feishu.qr.cancel'), t('feishuQrCancelled'), t('feishuQrFailed'));
          };

          const unbindFeishu = async () => {
            await feishuRun(() => call('feishu.unbind'), t('feishuUnbound'), t('feishuSaveFail'));
          };

          const pushFeishu = async (sessionId) => {
            await feishuRun(
              () => call('feishu.push', sessionId ? { sessionId } : {}),
              (value) => (value && value.fallback ? t('feishuPushed') + '（纯文本回退）' : t('feishuPushed') + (value && value.sent ? ' · ' + String(value.sent) + ' 张卡片' : '')),
              t('feishuPushFail'),
            );
          };

          const resetFeishu = async () => {
            await feishuRun(() => call('feishu.reset'), t('feishuReset'), t('feishuSaveFail'));
            if (aliveRef.current) { setFeishuAppIdDraft(null); setFeishuSecretDraft(''); setFeishuDomainDraft(null); }
          };

          // ── 待答提问 ──

          const updateAnswer = (draftKey, qid, updater) => {
            setAnswerDraft((prev) => {
              const byCall = { ...(prev[draftKey] || {}) };
              const current = byCall[qid] && typeof byCall[qid] === 'object' ? byCall[qid] : { selected: [], custom: '' };
              byCall[qid] = updater(current);
              return { ...prev, [draftKey]: byCall };
            });
          };

          const toggleOption = (draftKey, qid, question, label) => {
            updateAnswer(draftKey, qid, (current) => {
              const selected = Array.isArray(current.selected) ? current.selected : [];
              let next;
              if (question.multiSelect) {
                next = selected.indexOf(label) === -1 ? selected.concat([label]) : selected.filter((item) => item !== label);
              } else {
                next = [label];
              }
              return { ...current, selected: next };
            });
          };

          const setCustomAnswer = (draftKey, qid, value) => {
            updateAnswer(draftKey, qid, (current) => ({ ...current, custom: value }));
          };

          const dropAnswerDraft = (draftKey) => {
            setAnswerDraft((prev) => {
              if (!prev || !Object.prototype.hasOwnProperty.call(prev, draftKey)) return prev;
              const next = { ...prev };
              delete next[draftKey];
              return next;
            });
          };

          const submitAnswers = async (hit) => {
            const sessionId = selectedRef.current;
            const childSessionId = hit.sessionId && hit.sessionId !== sessionId ? String(hit.sessionId) : null;
            const targetSessionId = childSessionId || sessionId;
            const callId = hit.callId;
            if (targetSessionId === null || callId === undefined || callId === null) return;
            if (answerBusy[callId+'::'+targetSessionId]) return;
            // FR-25：只读 share 不能代答
            if (accessRef.current && accessRef.current.readOnly) {
              setNotice({ tone: 'warn', text: t('answerReadOnly') });
              return;
            }
            // FR-21：open 不可提交（卡片上也会禁用，这里再挡一次）
            if (hit.state === 'open' && !hit.token) {
              setNotice({ tone: 'warn', text: t('answerNotReady') });
              return;
            }
            const questions = Array.isArray(hit.questions) ? hit.questions : [];
            if (questions.length === 0) {
              setNotice({ tone: 'warn', text: t('answerNoQuestions') });
              return;
            }
            const draftKey = String(callId) + '::' + String(childSessionId || sessionId || '');
            const draft = answerDraft[draftKey] || {};
            const answers = questions.map((q, index) => {
              const key = questionKey(q, index);
              const current = draft[key] && typeof draft[key] === 'object' ? draft[key] : { selected: [], custom: '' };
              const item = {
                id: q.id !== undefined && q.id !== null ? q.id : key,
                selected: Array.isArray(current.selected) ? current.selected.slice() : [],
              };
              const custom = typeof current.custom === 'string' ? current.custom.trim() : '';
              if (custom !== '') item.custom = custom;
              return item;
            });
            setAnswerBusy((prev) => ({ ...prev, [draftKey]: true }));
            setNotice(null);
            try {
              const result = await call('answer', { sessionId: targetSessionId, callId, answers });
              if (!aliveRef.current) return;
              const status = result && typeof result === 'object' ? result.status : undefined;
              const message = result && typeof result === 'object' && result.message ? String(result.message) : '';
              if (status === 'answered' || status === 'pending') {
                void refresh({force:true,silent:true});
                setNotice({ tone: 'success', text: message || t('answered') });
                dropAnswerDraft(draftKey);
                void refresh();
                reloadDetail(true);
              } else if (status === 'stale') {
                setNotice({ tone: 'warn', text: t('answerStale') });
                dropAnswerDraft(draftKey);
                void refresh();
                reloadDetail(true);
              } else if (status === 'queued') {
                setNotice({ tone: 'warn', text: t('answerQueued') });
                // FR-23：另一端可能已经答上（回复已排队）；刷新投影让卡片自动收掉
                void refresh();
                reloadDetail(true);
              } else if (status === 'not-ready') {
                setNotice({ tone: 'warn', text: message || t('answerNotReady') });
                void refresh();
                reloadDetail(true);
              } else if (status === 'delegated') {
                setNotice({ tone: 'warn', text: message || t('answerDelegated') });
              } else if (status === 'caller-not-live') {
                setNotice({ tone: 'warn', text: message || t('answerCallerNotLive') });
              } else if (status === 'bad-answer') {
                setNotice({ tone: 'error', text: message || t('answerFail') + t('status_bad_answer') });
              } else {
                setNotice({ tone: 'error', text: (t('answerFail') + (message || String(status || t('unknown')))) });
              }
            } catch (err) {
              if (aliveRef.current) setNotice({ tone: 'error', text: t('answerFail') + errorMessage(err) });
            } finally {
              if (aliveRef.current) {
                setAnswerBusy((prev) => {
                  const next = { ...prev };
                  delete next[draftKey];
                  return next;
                });
              }
            }
          };

          // ── 行动卡（经确认后执行；只有 accepted / settled 算成功） ──

          const runCard = async (action) => {
            const sessionId = action.sessionId;
            setCardBusy(action.callId);
            setNotice(null);
            try {
              const result = await call('decide', { sessionId, callId: action.callId, verb: action.verb });
              if (!aliveRef.current) return;
              const status = result && typeof result === 'object' ? result.status : undefined;
              const message = result && typeof result === 'object' && result.message ? String(result.message) : '';
              if (status === 'accepted' || status === 'settled') {
                setNotice({ tone: 'success', text: message || t('cardDone') });
                void refresh();
                if (selectedRef.current === sessionId) reloadDetail(true);
              } else {
                setNotice({ tone: 'error', text: message || t('cardRefused') });
                if (selectedRef.current === sessionId) {
                  void refresh();
                  reloadDetail(true);
                }
              }
            } catch (err) {
              if (aliveRef.current) setNotice({ tone: 'error', text: errorMessage(err) });
            } finally {
              if (aliveRef.current) setCardBusy((current) => (current === action.callId ? null : current));
            }
          };

          // ── 模型切换（经确认；note 必须显示） ──

          const applyModel = async (action) => {
            const res = await run(async () => {
              return await call('model.set', { sessionId: action.sessionId, provider: action.provider, model: action.model,...(action.interrupt?{interrupt:true}:{}) });
            }, (value) => {
              const selectedModel = value && value.selected
                ? [value.selected.provider, value.selected.model].filter((part) => part !== undefined && part !== null && part !== '').join('/')
                : '';
              const parts = [];
              if (selectedModel) parts.push(t('modelSwitched') + '：' + selectedModel);
              if (value && value.note) parts.push(String(value.note));
              return { tone: value && value.note ? 'warn' : 'success', text: parts.join('\n') || t('modelSwitched') };
            }, t('modelFail'));
            if (res.ok) {
              setTargetModel(''); setInterrupt(false); setSearchModel('');
              void loadCatalog();
              void refresh();
              if (selectedRef.current !== null) reloadDetail(true);
            }
          };

          // ── 总管家（经确认） ──

          const applyAdopt = async (action) => {
            const res = await run(async () => {
              const body = action.clear ? { sessionId: action.sessionId, clear: true } : { sessionId: action.sessionId };
              const value = await call('adopt', body);
              applySnapshot(value);
              return value;
            }, action.clear ? t('adoptCleared') : t('adopted'));
            if (res.ok && !action.clear) {
              // 0.3（FR-10）：adopt 已自动把会话加入常用并置顶；刷新一次确保首行就是它
              void refresh({ force: true });
            }
          };

          // ── 核对确认弹层 ──

          const confirmPending = () => {
            const action = pendingAction;
            if (!action || busyRef.current) return;
            setPendingAction(null);
            if (action.kind === 'adopt') void applyAdopt(action);
            else if (action.kind === 'model') void applyModel(action);
            else if (action.kind === 'card') void runCard(action);
            else if (action.kind === 'share') void createShare(action);
            else if (action.kind === 'shareStop') void stopShare(action);
            else if (action.kind === 'feishuReset') void resetFeishu();
            else if (action.kind === 'unwatch') void unwatch(action.sessionId);
          };

          // ── 提纲 ──

          const editOutline = (value) => {
            dirtyVersionRef.current += 1;
            dirtyRef.current = true;
            setOutlineDirty(true);
            setOutlineDraftText(value);
          };

          const draftOutline = async () => {
            const sessionId = selectedRef.current;
            if (sessionId === null || outlineSaving || outlineDrafting || busy) return;
            const version = dirtyVersionRef.current;
            setOutlineDrafting(true);
            setNotice(null);
            try {
              const value = await call('outline.draft', { sessionId });
              if (!aliveRef.current || selectedRef.current !== sessionId) return;
              if (dirtyVersionRef.current !== version) {
                // 生成期间用户又改了：不覆盖，保留用户的新文字
                setNotice({ tone: 'warn', text: t('outlineDraftSkipped') });
                return;
              }
              const text = value && value.outline !== undefined && value.outline !== null ? String(value.outline) : '';
              dirtyVersionRef.current += 1;
              dirtyRef.current = true; // 骨架还没保存，轮询不能把它冲掉
              setOutlineDirty(true);
              setOutlineDraftText(text);
              setNotice({ tone: 'success', text: t('outlineDraftDone') });
            } catch (err) {
              if (aliveRef.current) setNotice({ tone: 'error', text: t('outlineDraftFail') + errorMessage(err) });
            } finally {
              if (aliveRef.current) setOutlineDrafting(false);
            }
          };

          const saveOutline = async () => {
            const sessionId = selectedRef.current;
            if (sessionId === null || outlineSaving || busy || typeof outlineDraftText !== 'string' || outlineDraftText.trim() === '') return;
            const version = dirtyVersionRef.current;
            const text = outlineDraftText;
            const current = detail && detail.sessionId === sessionId ? detail : null;
            let turnsCovered;
            if (current && current.outline && typeof current.outline.turnsCovered === 'number') turnsCovered = current.outline.turnsCovered;
            else if (current && Array.isArray(current.turns) && current.turns.length > 0) turnsCovered = current.turns[current.turns.length - 1];
            setOutlineSaving(true);
            setNotice(null);
            try {
              const value = await call('outline.save', { sessionId, outline: text, turnsCovered });
              if (!aliveRef.current) return;
              setDetail((prev) => {
                if (!prev || prev.sessionId !== sessionId) return prev;
                return { ...prev, outline: value && value.outline ? value.outline : prev.outline };
              });
              if (selectedRef.current === sessionId && dirtyVersionRef.current === version) {
                dirtyRef.current = false;
                setOutlineDirty(false);
              }
              setNotice({ tone: 'success', text: t('outlineSaved') });
            } catch (err) {
              if (aliveRef.current) setNotice({ tone: 'error', text: t('outlineSaveFail') + errorMessage(err) });
            } finally {
              if (aliveRef.current) setOutlineSaving(false);
            }
          };

          // ── 给会话发消息（排队 / 插话） ──

          const sendAsk = async () => {
            const sessionId = selectedRef.current;
            const text = askText;
            const mode = askMode === 'steer' ? 'steer' : 'queue';
            if (sessionId === null || text.trim() === '') return;
            if (accessRef.current && accessRef.current.readOnly) {
              setNotice({ tone: 'warn', text: t('readOnlyAction') });
              return;
            }
            if (busyRef.current) return;
            busyRef.current = true;
            if (aliveRef.current) setBusy(true);
            if(sessionId===snapshot?.stewardId && /^\/models(?:\s|$)/i.test(text.trim())){
              try{if(accessRef.current?.mode!=='owner')throw Error('仅本机所有者可操作');
                const v=await call('supervisor.models',{key:text.trim().slice(7).trim()});
                if(aliveRef.current){setModelReply({sessionId,message:v.message});setAskText('');setNotice({tone:'success',text:'模型接口已响应（未向模型发送该命令）'})}
              }catch(err){if(aliveRef.current)setNotice({tone:'error',text:errorMessage(err)})}
              finally{busyRef.current=false;if(aliveRef.current)setBusy(false)}return;
            }
            if(/^(?:\/worklog(?=$|[\s：:])|本周记录(?=$|[\s：:]))/iu.test(text.trim())){
              try {
                if(!localOrchestrationOwner(accessRef.current))throw Error('本周工作只在本机面板开放。');
                const result=await timedRead('owner.ask',{sessionId,text,mode,requestId:worklogOpId()},6500);
                if(aliveRef.current){setWorklogLink({key:result.worklogKey});setNotice({tone:'success',text:result.message});setAskText(prev=>prev===text?'':prev);}
              }catch(err){if(aliveRef.current){
                const matches=err?.details?.matches;
                setNotice({tone:'error',text:(err?.message||'没有创建提案。')+(matches?.length?' '+matches.map((x,i)=>(i+1)+'. '+WEEK_GROUPS[x.section]+'：'+x.excerpt).join('；'):'')});
              }}finally{busyRef.current=false;if(aliveRef.current)setBusy(false);}
              return;
            }
            // 0.3.8：用户发送消息时强制滚到底部（即使之前正在中间阅读）
            chatForceRef.current = true;
            chatStickRef.current = true;
            scrollChatToBottom();
            // FR-6：乐观插入（pending 态，≤2s 出现在详情里）；失败标红可重试；输入框内容保留到成功为止
            const localId = 'local-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
            const optimisticItem = { id: localId, sessionId, text, mode, at: Date.now(), status: 'pending' };
            setOptimistic((prev) => ({ ...prev, [sessionId]: (Array.isArray(prev[sessionId]) ? prev[sessionId] : []).concat([optimisticItem]) }));
            setNotice(null);
            const mark = (status) => setOptimistic((prev) => {
              const list = Array.isArray(prev[sessionId]) ? prev[sessionId] : [];
              return { ...prev, [sessionId]: list.map((item) => (item.id === localId ? { ...item, status } : item)) };
            });
            try {
              const routed=await call(accessRef.current?.mode==='owner'?'owner.ask':'ask', { sessionId, text, mode, requestId:localId });
              if (!aliveRef.current) return;
              // 服务端已接受：把这条乐观消息转正（保留展示直到下一次 detail 刷新里能读到它）
              mark('sent');
              if (selectedRef.current === sessionId && askText === text) setAskText('');
              if(routed?.delegation||routed?.statusReply)setModelReply({sessionId,message:routed.message});
              setNotice({ tone: routed?.delegation&&!routed.accepted?'warn':'success', text: routed?.message || (mode === 'steer' ? t('askSentSteer') : t('askSentQueue')) });
              void refresh({ force: false, silent: true });
              if (selectedRef.current === sessionId) reloadDetail(true);
              // 后续刷新读到真实消息后清掉本地占位（避免重复显示）
              setTimeout(() => {
                if (!aliveRef.current) return;
                setOptimistic((prev) => {
                  const list = Array.isArray(prev[sessionId]) ? prev[sessionId] : [];
                  const next = list.filter((item) => item.id !== localId);
                  return next.length === 0 ? (() => { const copy = { ...prev }; delete copy[sessionId]; return copy; })() : { ...prev, [sessionId]: next };
                });
              }, 4000);
            } catch (err) {
              mark('failed');
              if (aliveRef.current) setNotice({ tone: 'error', text: t('askFail') + errorMessage(err) + ' · ' + t('msgFailed') });
              // 失败：保留 askText，不替用户清空；用户可点气泡上的「重试」
            } finally {
              busyRef.current = false;
              if (aliveRef.current) setBusy(false);
            }
          };

          const retryOptimistic = async (sessionId, item) => {
            if (busyRef.current) return;
            busyRef.current = true;
            if (aliveRef.current) setBusy(true);
            chatForceRef.current = true;
            chatStickRef.current = true;
            scrollChatToBottom();
            const mark = (status) => setOptimistic((prev) => {
              const list = Array.isArray(prev[sessionId]) ? prev[sessionId] : [];
              return { ...prev, [sessionId]: list.map((entry) => (entry.id === item.id ? { ...entry, status } : entry)) };
            });
            mark('pending');
            try {
              const routed=await call(accessRef.current?.mode==='owner'?'owner.ask':'ask', { sessionId, text: item.text, mode: item.mode, requestId:item.id });
              if(routed?.delegation||routed?.statusReply)setNotice({tone:routed.accepted?'success':'error',text:routed.message});
              if (!aliveRef.current) return;
              mark('sent');
              void refresh({ force: false, silent: true });
              if (selectedRef.current === sessionId) reloadDetail(true);
            } catch (err) {
              mark('failed');
              if (aliveRef.current) setNotice({ tone: 'error', text: t('askFail') + errorMessage(err) });
            } finally {
              busyRef.current = false;
              if (aliveRef.current) setBusy(false);
            }
          };

          const dismissOptimistic = (sessionId, localId) => {
            setOptimistic((prev) => {
              const list = Array.isArray(prev[sessionId]) ? prev[sessionId] : [];
              const next = list.filter((item) => item.id !== localId);
              if (next.length > 0) return { ...prev, [sessionId]: next };
              const copy = { ...prev };
              delete copy[sessionId];
              return copy;
            });
          };

          // ── 详情加载控制 ──

          const setDetailMode = (nextShow) => {
            const next = Boolean(nextShow);
            if (next === showTools) return;
            setShowTools(next);
            const sid = selectedRef.current;
            if (sid !== null) void loadDetail(sid, { turns: detailTurns, includeTools: next });
          };
          const toggleTools = () => setDetailMode(!showTools);

          const loadMoreTurns = () => {
            if (detailTurns >= MAX_TURNS) return;
            const next = Math.min(MAX_TURNS, detailTurns + TURN_STEP);
            // 0.3.10：加载更早上下文后保持当前阅读位置（记录旧高度与滚动位置，详情回来再修正）
            const el = chatBodyRef.current;
            chatOlderRef.current = el ? { height: el.scrollHeight, top: el.scrollTop } : null;
            chatStickRef.current = false;
            chatForceRef.current = false;
            setDetailTurns(next);
            syncToBottom(chatBodyRef.current);
            const sid = selectedRef.current;
            if (sid !== null) void loadDetail(sid, { turns: next, includeTools: showTools });
          };

          const retryDetail = () => {
            const sid = selectedRef.current;
            if (sid !== null) void loadDetail(sid, { turns: detailTurns, includeTools: showTools });
          };

          // ── 0.3.3 头像设置（owner 专用；只读分享隐藏入口） ──

          const saveAvatar = async (rawValue) => {
            if (accessRef.current && accessRef.current.readOnly) {
              setAvatarError(t('readOnlyAction'));
              return;
            }
            if (avatarBusy || busyRef.current) return;
            const value = typeof rawValue === 'string' ? rawValue.trim() : '';
            setAvatarError(null);
            setAvatarBusy(true);
            try {
              const snapshotValue = await call('avatar.set', { avatar: value });
              if (!aliveRef.current) return;
              if (snapshotValue && Array.isArray(snapshotValue.rows)) {
                applySnapshot(snapshotValue);
              } else {
                await refresh({ force: true, silent: true });
              }
              setAvatarDraft('');
              setNotice({ tone: 'success', text: value === '' ? t('avatarCleared') : t('avatarSaved') });
            } catch (err) {
              if (aliveRef.current) setAvatarError(t('avatarFail') + errorMessage(err));
            } finally {
              if (aliveRef.current) setAvatarBusy(false);
            }
          };

          const MAX_AVATAR_CHARS = 400000;
          const pickAvatarFile = (file, input) => {
            if (!file) return;
            if (accessRef.current && accessRef.current.readOnly) {
              setAvatarError(t('readOnlyAction'));
              return;
            }
            const type = typeof file.type === 'string' ? file.type : '';
            if (['image/png', 'image/jpeg', 'image/webp', 'image/gif'].indexOf(type) === -1) {
              setAvatarError(t('avatarBadType'));
              if (input) input.value = '';
              return;
            }
            if (typeof FileReader === 'undefined') {
              setAvatarError(t('avatarReadFail'));
              if (input) input.value = '';
              return;
            }
            setAvatarError(null);
            const reader = new FileReader();
            reader.onerror = () => {
              if (aliveRef.current) setAvatarError(t('avatarReadFail'));
              if (input) input.value = '';
            };
            reader.onload = () => {
              if (input) input.value = '';
              if (!aliveRef.current) return;
              const dataUrl = typeof reader.result === 'string' ? reader.result : '';
              if (dataUrl.length > MAX_AVATAR_CHARS) {
                setAvatarError(t('avatarTooBig'));
                return;
              }
              if (dataUrl === '') {
                setAvatarError(t('avatarReadFail'));
                return;
              }
              setAvatarDraft(dataUrl);
              void saveAvatar(dataUrl);
            };
            reader.readAsDataURL(file);
          };

          // ── 派生数据 ──

          const rows = snapshot && Array.isArray(snapshot.rows) ? snapshot.rows : [];
          const suggestions = snapshot && Array.isArray(snapshot.suggestions) ? snapshot.suggestions : [];
          const suggestPool = snapshot && Array.isArray(snapshot.suggestPool) ? snapshot.suggestPool : [];
          const shares = snapshot && Array.isArray(snapshot.shares) ? snapshot.shares : [];
          const stewardId = snapshot ? snapshot.stewardId : null;
          const stewardRow = stewardId ? rows.find((row) => row.sessionId === stewardId) : null;
          const stewardName = stewardId ? (stewardRow && (stewardRow.display || stewardRow.alias || stewardRow.title) || stewardId) : null;
          // 0.3.3：总管家头像（snapshot.settings.stewardAvatar）与摘要条计数
          const savedAvatar = snapshot && snapshot.settings && typeof snapshot.settings === 'object'
            ? snapshot.settings.stewardAvatar
            : null;
          const customAvatar = typeof savedAvatar === 'string' ? savedAvatar.trim() : '';
          const botAvatarUrl = snapshot?.settings?.feishu?.avatarUrl || '';
          const followAvatar = snapshot?.settings?.followBotAvatar ?? !customAvatar;
          const stewardAvatar = (followAvatar && botAvatarUrl) || customAvatar;
          const avatarControls = () => {
            if (access.readOnly || (!feishuState?.bot && !botAvatarUrl)) return null;
            const change = async enabled => {
              if (access.readOnly) return;
              setAvatarError(null);
              const res = await run(() => call('avatar.follow', {enabled}), t('avatarSaved'), t('avatarFail'));
              if (res.ok && aliveRef.current) applySnapshot(res.value);
            };
            const following = followAvatar && Boolean(botAvatarUrl);
            return h('div', {className:'stw-row'},
              botAvatarUrl ? renderAvatar(botAvatarUrl, 'sm') : null,
              h('button', {type:'button',className:'stw-btn',disabled:busy || avatarBusy || !feishuState?.bot,
                onClick:()=>change(true)}, t(following ? 'refreshBotAvatar' : 'syncBotAvatar')),
              following ? h('button', {type:'button',className:'stw-btn',disabled:busy || avatarBusy,
                onClick:()=>change(false)}, t(customAvatar ? 'restoreAvatar' : 'stopBotAvatar')) : null,
              following ? h('span',{className:'stw-hint'},t('followingAvatar')) : null);
          };
          // 各任务可单独覆盖旧版联动开关。
          const savedAutoDigest = snapshot && snapshot.settings && typeof snapshot.settings === 'object'
            ? snapshot.settings.autoDigest
            : null;
          const generation = snapshot?.settings?.generation || {};
          const autoFor = kind => generation[kind]?.auto ?? (kind === 'timeline' || savedAutoDigest?.enabled !== false);
          const autoDigestEnabled = autoFor('outline') && autoFor('summary');
          const countAllRows = (list) => {
            let total = 0;
            for (const row of Array.isArray(list) ? list : []) {
              if (!row || typeof row !== 'object') continue;
              total += 1;
              if (Array.isArray(row.children) && row.children.length > 0) total += countAllRows(row.children);
            }
            return total;
          };
          const needsYouOf = (row) => Boolean(row && (
            row.status === 'needs-you'
            || Number(row.pendingQuestions) > 0
            || Number(row.pendingCards) > 0
          ));
          const countNeedsYou = (list) => {
            let total = 0;
            for (const row of Array.isArray(list) ? list : []) {
              if (!row || typeof row !== 'object') continue;
              if (needsYouOf(row)) total += 1;
              if (Array.isArray(row.children) && row.children.length > 0) total += countNeedsYou(row.children);
            }
            return total;
          };
          const workingCount = countAllRows(rows.filter((row) => row && row.status === 'working'));
          const needsYouCount = countNeedsYou(rows);
          const summaryOutline = snapshot && typeof snapshot.stewardOutline === 'string'
            ? (snapshot.stewardOutline.split('\n').map((line) => line.trim()).find((line) => line !== '') || '')
            : (stewardRow && stewardRow.outlineFirstLine ? String(stewardRow.outlineFirstLine) : '');

          const selectedFound = selected !== null ? findRowInSnapshot(rows, selected) : null;
          const selectedRow = selectedFound ? selectedFound.row : null;
          const selectedIsTop = Boolean(selectedFound && selectedFound.top);
          const modelOptions = modelOptionsFromCatalog(catalog);
          // 0.3.2：只有 detail 属于当前选中的会话时才用它算派生数据；否则旧详情（上一个会话的原文、
          // 待拍板、轮次数）会先于新详情画出来，看起来像「总管家详情显示的是 smallY 的内容」。
          const activeDetail = detail && detail.sessionId === selected ? detail : null;
          const attention = activeDetail && Array.isArray(activeDetail.attention) ? activeDetail.attention : [];
          const parsedTurns = React.useMemo(()=>turnsOfDetail(activeDetail),[activeDetail]);
          // 0.3.3：默认简洁模式，只画用户与管家/子会话回复；详细模式才带系统注入与工具块
          const visibleTurns = React.useMemo(()=>showTools ? parsedTurns : simpleTurns(parsedTurns),[parsedTurns,showTools]);
          const shownTurns = activeDetail && Array.isArray(activeDetail.turns) ? activeDetail.turns.length : 0;
          const totalTurns = activeDetail && typeof activeDetail.totalTurns === 'number' ? activeDetail.totalTurns : null;
          // 0.3.10：不再有「最多 20 轮」上限；只要还有更早的轮次就允许继续加载
          const hasMoreTurns = (totalTurns !== null ? shownTurns < totalTurns : shownTurns >= detailTurns) && shownTurns > 0 && detailTurns < MAX_TURNS;
          const shareLink = shareResult && shareResult.link ? shareResult.link : '';
          const shareQrSvg = shareResult && isSafeQrSvg(shareResult.qr)
            ? shareResult.qr.trim()
            : (qr && shareLink && qr.link === shareLink ? qr.svg : null);

          // 0.3.8：内容变化后滚动定位——用户发送/切换会话（force）必到底部；
          // 已在底部则跟随管家新回复下滚；用户在中间阅读（stick=false）时不动。
          React.useEffect(() => {
            if (tab !== 'chat') return;
            const el = chatBodyRef.current;
            if (!el) return;
            if (chatAutoScroll(chatStickRef.current, chatForceRef.current)) scrollChatToBottom();
            syncToBottom(el);
          }, [selected, tab, activeDetail, optimistic, visibleTurns.length, showTools]);

          // 0.3.10：顶部「加载更多之前的上下文」回来后，把视口锚定在原来看的那一轮
          React.useEffect(() => {
            const pending = chatOlderRef.current;
            if (!pending) return;
            const el = chatBodyRef.current;
            if (!el) return;
            chatOlderRef.current = null;
            el.scrollTop = Math.max(0, el.scrollHeight - pending.height + pending.top);
            syncToBottom(el);
          }, [activeDetail]);

          React.useEffect(()=>{
            const rail=chatBodyRef.current?.querySelector?.('.stw-turn-rail');
            const dot=rail?.querySelector?.('[aria-pressed=true]');
            // 参照 DSH：仅在 active 刻度越过两端 24px 淡出带时把它滚回轨道中央。
            if(!dot || typeof rail.scrollTop !== 'number') return;
            if(!(Number(rail.clientHeight) > 0)) return;
            const center = Number(dot.offsetTop) + Number(dot.offsetHeight) / 2;
            const topFade = Number(rail.scrollTop) + 24;
            const bottomFade = Number(rail.scrollTop) + Number(rail.clientHeight) - 24;
            if (center < topFade || center > bottomFade)
              rail.scrollTop=Math.max(0,center - Number(rail.clientHeight)/2);
          },[activeTurn,visibleTurns.length]);
          // ───────────── 渲染：小组件（普通函数，不是新组件类型，不会丢状态） ─────────────

          const statusBadge = (status) => {
            const meta = STATUS_META[status] || { labelKey: 'status_cold', color: 'var(--dsw-alias-label-secondary)' };
            return h('span', { className: 'stw-badge', style: { color: meta.color } },
              h('span', { className: 'stw-dot', style: { background: meta.color }, 'aria-hidden': true }),
              h('span', null, t(meta.labelKey)));
          };

          // 0.3.3：总管家头像（图片 / 短文字 / 默认「管」字标识）
          const renderAvatar = (value, size) => {
            const kind = avatarKind(value);
            const cls = 'stw-avatar' + (size === 'md' ? ' stw-avatar-md' : (size === 'lg' ? ' stw-avatar-lg' : ''));
            const label = t('avatarTitle');
            if (kind === 'image') {
              return h('span', { className: cls },
                h('img', { src: String(value).trim(), alt: label, loading: 'lazy' }));
            }
            const text = kind === 'text' ? String(value).trim() : '';
            if (text === '') return h('span', { className: cls, role: 'img', 'aria-label': label }, t('avatarDefault'));
            const chars = typeof Intl.Segmenter === 'function'
              ? Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), x => x.segment)
              : Array.from(text);
            const columns = chars.length > 4 ? Math.ceil(chars.length / 2) : chars.length;
            const lines = [chars.slice(0, columns).join(''), chars.slice(columns).join('')].filter(Boolean);
            const diameter = size === 'md' ? 36 : size === 'lg' ? 44 : 28;
            const fontSize = Math.min(diameter * 0.48, diameter * 0.74 / Math.max(1, columns));
            return h('span', { className: cls, role: 'img', 'aria-label': label + '：' + text, title: text },
              h('span', { className: 'stw-avatar-text', style: { fontSize: fontSize + 'px' }, 'aria-hidden': true },
                lines.map((line, index) => h('span', { key: index }, line))));
          };

          // 0.3.11：总管家提纲——四节（目标 / 已完成 / 正在做 / 阻碍）各用彩色标签开头，字号与间距加大；
          // 没有节标题的旧提纲（或骨架稿）仍按纯文本显示，不丢内容。
          const renderOutlineBody = () => {
            if (summaryOutlineText.trim() === '') {
              return h('div', { className: 'stw-hint' }, summaryOutline ? summaryOutline : t('summaryOutlineEmpty'));
            }
            const parsed = parseOutlineSections(summaryOutlineText);
            if (parsed.sections.length === 0) {
              return h('div', { className: 'stw-summary-outline-text' }, summaryOutlineText);
            }
            const nodes = [];
            if (parsed.rest.length > 0) {
              nodes.push(h('div', { key: 'rest', className: 'stw-outline-rest' }, parsed.rest.join('\n')));
            }
            for (const section of parsed.sections) {
              const body = section.text.trim();
              nodes.push(h('div', { key: section.key, className: 'stw-outline-section stw-outline-section-' + section.key },
                h('span', { className: 'stw-outline-tag stw-outline-tag-' + section.key }, t(section.labelKey)),
                body !== ''
                  ? h('div', { className: 'stw-outline-body' }, body)
                  : h('div', { className: 'stw-outline-body stw-outline-empty' }, t('outlineEmptySection'))));
            }
            return h('div', { className: 'stw-outline' }, nodes);
          };

          // 0.3.4：摘要标签页（独立整页，不再被头栏挤压）。保留 .stw-summary 类与「在跑 N / 待拍板 N / 常用 N」文字。
          const summaryOutlineText = snapshot && typeof snapshot.stewardOutline === 'string'
            ? snapshot.stewardOutline
            : (stewardRow && typeof stewardRow.outline === 'string' ? stewardRow.outline : '');

          // 0.3.7：常用会话汇总表——每个常用会话一行，三列内容都来自模型的 summary op。
          // 0.3.9：新增「状态」「活跃时间」两列（由程序按事实填充，不交给模型编），并按状态突出整行。
          const renderSummaryTable = () => {
            // 0.3.13：汇总结果已落库（snapshot.summary）；本地手动生成的结果与它取较新的一份。
            const stored = snapshot && snapshot.summary && typeof snapshot.summary === 'object' ? snapshot.summary : null;
            const local = summary && typeof summary === 'object' ? summary : null;
            const value = local && stored
              ? (String(local.generatedAt || '') > String(stored.generatedAt || '') ? local : stored)
              : (local || stored);
            const list = value && Array.isArray(value.rows) ? value.rows : [];
            const cellText = (text) => String(text ?? '').trim() === '' ? '—' : String(text);
            return h('div', { className: 'stw-section stw-summary-block', 'aria-label': t('summaryTableTitle') },
              h('div', { className: 'stw-row' },
                h('span', { className: 'stw-section-title', style: { flex: '1 1 auto' } }, t('summaryTableTitle')),
                h('button',{type:'button',className:'stw-btn',disabled:summaryBusy||busy||access.readOnly,
                  title:'截取进行中的文字和工具状态，不打断任务',onClick:()=>void generateSummary(true)},'强制汇总'),
                value?.forced ? h('span',{className:'stw-chip'},'含进行中进度') : null,
                value && value.generatedAt
                  ? h('span', { className: 'stw-chip' }, fmt(t('summaryGeneratedAt'), { t: formatIsoTime(value.generatedAt) }))
                  : null,
                value && value.generatedBy
                  ? h('span', { className: 'stw-chip' }, value.generatedBy === 'auto' ? t('summaryGeneratedByAuto') : t('summaryGeneratedByManual'))
                  : null,
                h('button', {
                  type: 'button', className: 'stw-btn stw-btn-primary',
                  disabled: summaryBusy || busy || access.readOnly,
                  onClick: () => { void generateSummary(); },
                }, summaryBusy ? t('summaryGenerating') : (value ? t('summaryRegenerate') : t('summaryGenerate')))),
              h('div', { className: 'stw-hint' }, autoFor('summary') ? t('summaryAutoHint') : t('summaryHint')),
              summaryError !== null ? h('div', { className: 'stw-notice stw-notice-error', role: 'alert' }, t('summaryFailed') + String(summaryError)) : null,
              summaryBusy && list.length === 0 ? h('div', { className: 'stw-hint', role: 'status' }, t('summaryGenerating')) : null,
              !summaryBusy && value === null && summaryError === null ? h('div', { className: 'stw-hint' }, t('summaryEmpty')) : null,
              list.length > 0
                ? h('div', { className: 'stw-table-wrap' },
                    h('table', { className: 'stw-summary-table' },
                      h('thead', null,
                        h('tr', null,
                          h('th', { className: 'stw-th' }, t('summaryColSession')),
                          h('th', { className: 'stw-th' }, t('summaryColStatus')),
                          h('th', { className: 'stw-th' }, t('summaryColActive')),
                          h('th', { className: 'stw-th' }, t('summaryColSituation')),
                          h('th', { className: 'stw-th' }, t('summaryColDecisions')),
                          h('th', { className: 'stw-th' }, t('summaryColAcceptance')))),
                      h('tbody', null,
                        list.map((item, index) => {
                          if (!item || typeof item !== 'object') return null;
                          const targetId = String(item.sessionId || '');
                          const status = typeof item.status === 'string' ? item.status : '';
                          const rowClass = 'stw-tr' + (status === 'needs-you' ? ' stw-tr-needs' : (status === 'working' ? ' stw-tr-working' : ''));
                          const updatedAt = typeof item.updatedAt === 'number' ? item.updatedAt : null;
                          const heat = activeHeat(updatedAt);
                          return h('tr', { key: 'sm-' + targetId + '-' + index, className: rowClass },
                            h('td', { className: 'stw-td', 'data-label': t('summaryColSession') },
                              h('button', {
                                type: 'button', className: 'stw-link-btn',
                                disabled: !targetId, title: t('summaryOpen'),
                                onClick: () => { if (targetId !== '') selectSession(targetId); },
                              }, (item.tag?'【'+item.tag+'】':'')+String(item.display || targetId))),
                            h('td', { className: 'stw-td', 'data-label': t('summaryColStatus') },
                              status ? h('span', { className: 'stw-status-cell' }, statusBadge(status)) : cellText('')),
                            h('td', { className: 'stw-td', 'data-label': t('summaryColActive') },
                              h('span', { className: 'stw-activity stw-act-' + heat, title: updatedAt !== null ? formatIsoTime(updatedAt) : undefined },
                                updatedAt !== null ? formatTime(updatedAt) : t('summaryActiveNone'),
                                heat === 'hot' ? h('span', { className: 'stw-dot ' + 'stw-act-dot-hot', 'aria-hidden': true }) : null)),
                            h('td', { className: 'stw-td', 'data-label': t('summaryColSituation') }, cellText(item.situation)),
                            h('td', { className: 'stw-td', 'data-label': t('summaryColDecisions') }, cellText(item.decisions)),
                            h('td', { className: 'stw-td', 'data-label': t('summaryColAcceptance') }, cellText(item.acceptance)));
                        }))))
                : null);
          };
          const renderSummaryPage = () => h('div', { className: 'stw-summary', 'aria-label': t('summaryLabel') },
            h('div', { className: 'stw-summary-hero' },
              renderAvatar(stewardAvatar, 'lg'),
              h('div', { className: 'stw-summary-id' },
                h('span', { className: 'stw-badge', style: { color: 'var(--dsw-alias-brand-primary)' } }, t('panel')),
                stewardId
                  ? h('span', { className: 'stw-summary-name' }, String(stewardName))
                  : h('span', { className: 'stw-hint' }, t('summaryNone')),
                stewardId ? h('span', { className: 'stw-code' }, String(stewardId)) : null),
              h('span', { className: 'stw-space' }),
              access.readOnly ? null : h('button', {
                type: 'button', className: 'stw-btn stw-btn-primary',
                disabled: busy || !stewardId || (shareUnavailable && !feishuState?.bound),
                title: shareUnavailable ? (shareCapabilityMessage || t('shareNoServiceHint')) : undefined,
                onClick: openShareOptions,
              }, t('shareCreate')),
              access.readOnly ? null : h('button',{className:'stw-btn stw-btn-primary',type:'button',disabled:busy,
                onClick:()=>feishuState?.bound ? pushFeishu('') : setTab('more')},feishuState?.bound?'发送飞书面板':'绑定飞书'),
              h('button', {
                type: 'button', className: 'stw-btn', disabled: busy || overviewBusy, title: t('overviewPage'),
                onClick: () => { void openOverviewPage(); },
              }, overviewBusy ? t('overviewLoading') : t('overviewPage'))),
            h('div', { className: 'stw-summary-meta', role: 'group', 'aria-label': t('summaryStatLabel') },
              h('span', { className: 'stw-chip stw-stat' }, fmt(t('summaryWorking'), { n: workingCount })),
              h('span', { className: 'stw-chip stw-stat' + (needsYouCount > 0 ? ' stw-summary-warn' : '') }, fmt(t('summaryPending'), { n: needsYouCount })),
              h('span', { className: 'stw-chip stw-stat' }, fmt(t('summaryTotal'), { n: rows.length }))),
            h('div', { className: 'stw-section stw-summary-outline-block' },
              h('div', { className: 'stw-section-title' }, t('summaryOutlineTitle')),
              renderOutlineBody()),
            renderMemos(),
            renderSummaryTable());

          const pendingSummary = (row) => {
            const parts = [];
            const q = typeof row.pendingQuestions === 'number' ? row.pendingQuestions : 0;
            const c = typeof row.pendingCards === 'number' ? row.pendingCards : 0;
            const queue = typeof row.queueCount === 'number' ? row.queueCount : 0;
            if (q > 0) parts.push(fmt(t('pendingQ'), { n: q }));
            if (c > 0) parts.push(fmt(t('pendingC'), { n: c }));
            if (queue > 0) parts.push(fmt(t('queueN'), { n: queue }));
            return parts;
          };

          const modelLabelOf = (row) => {
            if (!row || !row.model) return '';
            if (row.model.label) return String(row.model.label);
            return [row.model.provider, row.model.model].filter(Boolean).join('/');
          };

          const rowPendingLines = (row) => {
            const lines = [];
            if (Array.isArray(row.pendingSummary)) {
              for (const item of row.pendingSummary) {
                if (item !== null && item !== undefined && String(item).trim() !== '') lines.push(String(item));
              }
            }
            if (Array.isArray(row.pendingInput)) {
              for (const item of row.pendingInput) {
                if (item === null || item === undefined) continue;
                const text = typeof item === 'string' ? item : (item.text || item.summary || JSON.stringify(item));
                if (String(text).trim() !== '') lines.push(String(text));
              }
            }
            return lines;
          };

          const renderHit = (hit, index) => {
            if (!hit || typeof hit !== 'object') return null;
            const kind = String(hit.kind || 'unknown');
            if (kind === 'tool-error' || kind === 'subagent-blocked') {
              const isErr = kind === 'tool-error';
              return h('div', {
                key: 'hit-' + index,
                className: 'stw-block ' + (isErr ? 'stw-block-error' : 'stw-block-warn'),
                role: 'status',
              },
                h('div', { className: 'stw-strong', style: { color: isErr ? 'var(--dsw-alias-state-error-primary)' : 'var(--dsw-alias-state-warn-primary)' } },
                  t(isErr ? 'hit_tool_error' : 'hit_subagent_blocked')),
                hit.text ? h('div', { className: 'stw-pre' }, String(hit.text)) : null,
                hit.at !== null && hit.at !== undefined ? h('div', { className: 'stw-chip' }, formatIsoTime(hit.at)) : null);
            }
            // 其他迹象：已知 kind 走字典，未知的直接显示原文
            const known = kind === 'question' ? t('answerTitle') : (kind === 'action-card' ? t('cardTitle') : '');
            return h('div', { key: 'hit-' + index, className: 'stw-block' },
              h('div', { className: 'stw-strong' }, known || kind),
              h('div', { className: 'stw-pre' }, String(hit.text || hit.title || '')));
          };

          const renderQuestion = (hit, index) => {
            const callId = hit.callId;
            const busyHere = Boolean(answerBusy[callId+'::'+String(hit.sessionId||selected||'')]);
            const draftKey = String(callId) + '::' + String(hit.sessionId || selected || '');
            const draft = answerDraft[draftKey] || {};
            const questions = Array.isArray(hit.questions) ? hit.questions : [];
            const questionState = hit.state === 'continued' ? 'continued' : 'open';
            const fieldsetTitle = [hit.header || t('answerTitle'), hit.text].filter((part) => part && String(part).trim() !== '').join(' · ');
            const readOnly = Boolean(accessRef.current && accessRef.current.readOnly);
            const answerElsewhere = !hit.token && answerNotice[callId] === 'answered-elsewhere' && questionState !== 'continued';
            // FR-23：另一端（原生界面）先答上后，卡片自动收成一条关闭态提示，不再允许提交
            if (answerElsewhere) {
              return h('div', { key: 'q-' + (callId || index), className: 'stw-block', role: 'status' },
                h('div', { className: 'stw-row' },
                  h('span', { className: 'stw-chip' }, t('answerElsewhere')),
                  h('span', { className: 'stw-chip' }, hit.header ? String(hit.header) : ''),
                  h('span', { className: 'stw-space' }),
                  h('button', {
                    type: 'button', className: 'stw-btn', disabled: readOnly,
                    onClick: () => { setAnswerNotice((prev) => { const copy = { ...prev }; delete copy[callId]; return copy; }); },
                  }, t('retry'))));
            }
            const disabledSubmit = Boolean(hit.pending) || busyHere || busy || questions.length === 0 || (questionState !== 'continued' && !hit.token) || readOnly;
            const childMark = hit.sessionId && selected && hit.sessionId !== selected;
            return h('div', { key: 'q-' + (callId || index), className: 'stw-block', role: 'group', 'aria-label': t('answerTitle') },
              h('div', { className: 'stw-row' },
                childMark ? h('span', { className: 'stw-badge' }, t('questionChild')) : null,
                questionState === 'open' ? h('span', { className: 'stw-badge', style: { color: 'var(--dsw-alias-state-warn-primary)' } }, t('questionOpen')) : null,
                readOnly ? h('span', { className: 'stw-badge' }, t('shareModeShortView')) : null),
              h('div', { className: 'stw-strong' }, fieldsetTitle || t('answerTitle')),
              hit.pending ? h('div',{className:'stw-hint'},'已暂存，等待宿主接收') : null,
              hit.header && hit.text ? h('div', { className: 'stw-hint' }, String(hit.header)) : null,
              questions.length === 0 ? h('div', { className: 'stw-hint' }, t('answerNoQuestions')) : null,
              questions.map((q, qi) => {
                const qid = questionKey(q, qi);
                const state = draft[qid] && typeof draft[qid] === 'object' ? draft[qid] : { selected: [], custom: '' };
                const selectedList = Array.isArray(state.selected) ? state.selected : [];
                const options = Array.isArray(q.options) ? q.options : [];
                const multi = Boolean(q.multiSelect);
                const inputDisabled = busyHere || (questionState !== 'continued' && !hit.token) || readOnly;
                return h('div', { key: qid, className: 'stw-q', role: multi ? 'group' : 'radiogroup', 'aria-label': String(q.question || q.header || t('answerTitle')) },
                  q.header ? h('div', { className: 'stw-chip' }, String(q.header)) : null,
                  h('div', { className: 'stw-q-title' }, String(q.question || '')),
                  q.detail ? h('div', { className: 'stw-hint' }, String(q.detail)) : null,
                  options.length > 0 ? h('div', { className: 'stw-options' }, options.map((option, oi) => {
                    const label = option && option.label !== undefined ? String(option.label) : String(option);
                    const description = option && option.description ? String(option.description) : '';
                    const checked = selectedList.indexOf(label) !== -1;
                    return h('button', {
                      key: label + '-' + oi,
                      type: 'button',
                      className: 'stw-option',
                      role: multi ? 'checkbox' : 'radio',
                      'aria-checked': checked ? 'true' : 'false',
                      disabled: inputDisabled,
                      onClick: () => { toggleOption(draftKey, qid, { multiSelect: multi }, label); },
                    },
                    h('span', { className: 'stw-option-label' }, (checked ? '✓ ' : '') + label),
                    description ? h('span', { className: 'stw-option-desc' }, description) : null);
                  })) : null,
                  h('input', {
                    className: 'stw-input',
                    type: 'text',
                    value: typeof state.custom === 'string' ? state.custom : '',
                    placeholder: t('customPlaceholder'),
                    'aria-label': t('customPlaceholder'),
                    disabled: inputDisabled,
                    onChange: (event) => { setCustomAnswer(draftKey, qid, event && event.target ? String(event.target.value) : ''); },
                  }));
              }),
              questionState === 'open' && !hit.token
                ? h('div', { className: 'stw-hint' }, t('answerNotReady'))
                : (readOnly ? h('div', { className: 'stw-hint' }, t('answerReadOnly')) : null),
              h('div', { className: 'stw-row' },
                h('button', {
                  type: 'button', className: 'stw-btn stw-btn-primary',
                  disabled: disabledSubmit,
                  onClick: () => { void submitAnswers(hit); },
                }, busyHere ? t('answerSubmitting') : t('answerSubmit'))));
          };

          const renderCard = (hit, index) => {
            const sessionId = selected;
            const callId = hit.callId;
            const action = hit.action ? String(hit.action) : '';
            const running = cardBusy === callId;
            const details = hit.details;
            let detailsNode = null;
            if (typeof details === 'string' && details.trim() !== '') detailsNode = h('div', { className: 'stw-pre' }, details);
            else if (details && typeof details === 'object' && Object.keys(details).length > 0) {
              let pretty;
              try { pretty = JSON.stringify(details, null, 2); } catch (_err) { pretty = String(details); }
              detailsNode = h('div', { className: 'stw-pre' }, pretty);
            }
            return h('div', { key: 'card-' + (callId || index), className: 'stw-block stw-block-warn', role: 'group', 'aria-label': t('cardTitle') },
              h('div', { className: 'stw-chip' }, t('cardTitle') + (action ? ' · ' + action : '')),
              hit.title ? h('div', { className: 'stw-strong' }, String(hit.title)) : null,
              hit.brief ? h('div', { className: 'stw-hint' }, String(hit.brief)) : null,
              detailsNode ? h('div', { className: 'stw-section' }, h('div', { className: 'stw-chip' }, t('cardDetails')), detailsNode) : null,
              action === '' ? h('div', { className: 'stw-hint', role: 'note' }, t('cardNoAction')) : null,
              h('div', { className: 'stw-row' },
                h('button', {
                  type: 'button', className: 'stw-btn stw-btn-warn',
                  disabled: running || busy || action === '',
                  onClick: () => {
                    if (action === '') { setNotice({ tone: 'warn', text: t('cardNoAction') }); return; }
                    setPendingAction({
                      kind: 'card', sessionId, callId, verb: action,
                      title: hit.title || action, brief: hit.brief || '',
                    });
                  },
                }, running ? t('cardRunning') : t('cardRun'))));
          };

          const renderAttention = () => {
            const list = [];
            attention.forEach((hit, index) => {
              if (!hit || typeof hit !== 'object') return;
              if (hit.kind === 'question') list.push(renderQuestion(hit, index));
              else if (hit.kind === 'action-card') list.push(renderCard(hit, index));
              else list.push(renderHit(hit, index));
            });
            // 0.3.5：对话页不再常驻「待你拍板 · 暂无」的空区块；只有真的有待答/行动卡时才出现
            if (list.length === 0) return null;
            return h('div', { className: 'stw-section stw-attention-inline' }, list);
          };

          // ───────────── 渲染：列表 ─────────────

          const countSubtree = (node) => {
            const kids = Array.isArray(node.children) ? node.children : [];
            let n = 0;
            for (const kid of kids) n += 1 + countSubtree(kid);
            return n;
          };

          const renameButton = (row, compact = false) => {
            if (access.readOnly || !row) return null;
            const name = row.title || row.alias || row.display || row.label || '';
            return h('button', {
              type:'button', className:compact?'stw-edit-title':'stw-btn', disabled:busy,
              title:'重命名会话', 'aria-label':'重命名会话 · ' + name,
              onClick:()=>setEditTitle({sessionId:row.sessionId,title:name === row.sessionId ? '' : name}),
            },compact?'✎':'重命名');
          };
          // 0.7.1：列表/侧栏条目的重命名入口改为操作子面板，重命名与移出常用放在一起。
          const rowMenuButton = (row, compact = false) => {
            if (access.readOnly || !row) return null;
            const name = row.title || row.alias || row.display || row.label || '';
            return h('button', {
              type:'button', className:compact?'stw-edit-title':'stw-btn', disabled:busy,
              title:'会话操作', 'aria-label':'会话操作 · ' + name, 'aria-haspopup':'dialog',
              onClick:()=>{ cancelListNavigation(); setRowMenu({
                sessionId: row.sessionId,
                display: String(row.display || row.alias || row.title || row.sessionId || ''),
                title: name === row.sessionId ? '' : name,
              }); },
            },compact?'⋯':'操作');
          };
          const rowMenuDialog = () => {
            if (!rowMenu) return null;
            const action = rowMenu;
            return h('div', { className: 'stw-overlay' },
              h('div', { className: 'stw-dialog', role: 'dialog', 'aria-modal': true, 'aria-label': '会话操作' },
                h('div', { className: 'stw-dialog-title' }, '会话操作'),
                h('div', { className: 'stw-note', style: { background: 'transparent', padding: '0', border: '0' } }, String(action.display || action.sessionId)),
                h('div', { className: 'stw-menu-actions' },
                  localOrchestrationOwner(access) && nativeAvailable() ? h('button', {
                    type: 'button', className: 'stw-btn', onClick: () => { setRowMenu(null); selectSession(action.sessionId); },
                  }, t('panelChat')) : null,
                  h('button', {
                    type: 'button', className: 'stw-btn', disabled: busy,
                    onClick: () => { setRowMenu(null); setEditTitle({ sessionId: action.sessionId, title: action.title }); },
                  }, '重命名'),
                  h('button', {
                    type: 'button', className: 'stw-btn stw-btn-danger', disabled: busy,
                    onClick: () => {
                      setRowMenu(null);
                      setPendingAction({ kind: 'unwatch', sessionId: action.sessionId, display: String(action.display || action.sessionId) });
                    },
                  }, t('unwatch')),
                  h('button', { type: 'button', className: 'stw-btn', disabled: busy, onClick: () => setRowMenu(null) }, t('cancel')))));
          };
          const titleDialog = () => !editTitle ? null : h('div',{className:'stw-overlay'},
            h('form',{className:'stw-dialog', role:'dialog', 'aria-modal':true,'aria-label':'重命名会话',
              onKeyDown:e=>{ if (!busy && e.key==='Escape') setEditTitle(null); },
              onSubmit:async e=>{
                e.preventDefault();
                if (access.readOnly || !editTitle.title.trim()) return;
                const result = await run(()=>call('session.rename',{sessionId:editTitle.sessionId,title:editTitle.title.trim()}),t('renamed'));
                if (result.ok) { applySnapshot(result.value); setEditTitle(null); }
                else setEditTitle({...editTitle,error:errorMessage(result.error)});
              }},
              h('strong',{className:'stw-dialog-title'},'重命名会话'),
              h('input',{className:'stw-input',autoFocus:true,required:true,disabled:busy,'aria-label':'会话名称',
                value:editTitle.title,onFocus:e=>e.target.select(),onChange:e=>setEditTitle({...editTitle,title:e.target.value,error:null})}),
              h('small',{className:'stw-hint'},'同步修改 DSH 会话标题，并清除本地别名。'),
              editTitle.error ? h('div',{role:'alert'},editTitle.error) : null,
              h('div',{className:'stw-row'},
                h('button',{type:'button',className:'stw-btn',disabled:busy,onClick:()=>setEditTitle(null)},t('cancel')),
                h('button',{type:'submit',className:'stw-btn stw-btn-primary',disabled:busy||!editTitle.title.trim()},t('renameSave')))));
          const renderChildTree = (forest, topId) => {
            const flat = flattenTree(forest, collapsed);
            if (flat.length === 0) return null;
            return h('div', { className: 'stw-tree', role: 'group', 'aria-label': t('childrenLabel') }, flat.map((entry) => {
              const node = entry.node;
              const child = node.row;
              const display = child.display || child.alias || child.title || child.label || child.sessionId;
              const isActive = selected === child.sessionId;
              const pend = pendingSummary(child);
              const lines = rowPendingLines(child);
              const directKids = countSubtree(node);
              return h('div', {
                key: child.sessionId,
                className: 'stw-node',
                style: node.indent > 0 ? {
                  marginLeft: String(node.indent * 14) + 'px',
                  paddingLeft: '8px',
                  borderLeft: '2px solid var(--stw-border)',
                } : undefined,
                'data-depth': String(node.indent),
              },
              h('div', { className: 'stw-card stw-card-child' + (isActive ? ' stw-card-active' : '') },
                h('button', {
                  type: 'button',
                  className: 'stw-card-main',
                  'aria-current': isActive ? 'true' : undefined,
                  ...listAction(child),
                },
                h('div', { className: 'stw-card-top' },
                  h('span', { className: 'stw-name', style: { fontSize: '14px' } }, String(display)),
                  statusBadge(child.status)),
                h('div', { className: 'stw-row' },
                  h('span', { className: 'stw-code' }, String(child.sessionId)),
                  child.activity ? h('span', { className: 'stw-chip' }, t('activityLabel') + ': ' + String(child.activity)) : null,
                  child.updatedAt !== null && child.updatedAt !== undefined ? h('span', { className: 'stw-chip' }, formatTime(child.updatedAt)) : null),
                modelLabelOf(child) ? h('div', { className: 'stw-chip' }, t('model') + ': ' + modelLabelOf(child)) : null,
                pend.length > 0 ? h('div', { className: 'stw-pending' }, pend.join(' · ')) : null,
                lines.map((line, i) => h('div', { key: 'pl-' + i, className: 'stw-chip' }, line)),
                child.outlineFirstLine ? h('div', { className: 'stw-chip' }, String(child.outlineFirstLine)) : null), panelChatButton(child), renameButton(child)
              ));
            }));
          };

          const cruiseHeader = (code, title, subtitle) => h('header', { className:'stw-cruise-head' },
            h('small', { className:'stw-cruise-kicker' }, 'STEWARD / '+code),
            h('h3', null, title), h('p', null, subtitle));
          const cruiseGroup = (id,title,...blocks) => h('section', { className:'stw-cruise-group', 'data-stw-group':id },
            h('h4', { className:'stw-cruise-group-title' }, title), ...blocks);
          const cruiseCard = (id,...blocks) => h('div', { className:'stw-cruise-tool', 'data-stw-tool':id },...blocks);
          const renderRowCard = (row, index, byTag = false) => {
            if (!row || typeof row !== 'object') return null;
            const forest = buildChildTree(row.children, row.sessionId);
            const totalKids = forest.reduce((sum, node) => sum + 1 + countSubtree(node), 0);
            const isOpen = !collapsed[row.sessionId];
            const isActive = selected === row.sessionId;
            const pend = pendingSummary(row);
            const lines = rowPendingLines(row);
            const display = row.display || row.alias || row.title || row.sessionId;
            return h('div', { key: row.sessionId || 'row-' + index, className: 'stw-section stw-cruise-session',
              draggable:!access.readOnly && row.sessionId!==stewardId,
              onDragStart:e=>e.dataTransfer.setData('application/x-steward-session',row.sessionId) },
              byTag && tags.length && row.sessionId!==stewardId ? h('select',{className:'stw-select',value:row.tag||'',disabled:busy||access.readOnly,'aria-label':'分组 · '+display,
                onChange:e=>writeTags({action:'assign',changes:[{sessionId:row.sessionId,tag:e.target.value}]})},
                h('option',{value:''},'未分组'),tags.map(tag=>h('option',{key:tag,value:tag},tag))) : null,
              h('div', { className: 'stw-card' + (isActive ? ' stw-card-active' : '') },
                row.pinned ? h('span', { className: 'stw-badge', style: { alignSelf: 'flex-start', color: 'var(--dsw-alias-brand-primary)' } },
                  h(StarIcon, { filled: true }), h('span', null, t('pinnedTag'))) : null,
                h('button', {
                  type: 'button', className: 'stw-card-main', 'data-cruise-session':row.sessionId,
                  'aria-current': isActive ? 'true' : undefined,
                  ...listAction(row),
                },
                h('div', { className: 'stw-card-top' },
                  row.sessionId === stewardId ? renderAvatar(stewardAvatar, 'sm') : null,
                  h('span', { className: 'stw-name', title:String(display) }, String(display)),
                  statusBadge(row.status)),
                row.tag ? h('span', { className: 'stw-cruise-session-tag' }, row.tag) : null,
                row.customLabel ? h('span', { className: 'stw-cruise-session-tag' }, row.customLabel) : null,
                pend.length > 0 ? h('div', { className: 'stw-pending' }, pend.join(' · ')) : null),
              panelChatButton(row), rowMenuButton(row),
              totalKids > 0 ? h('button', {
                type: 'button', className: 'stw-btn', 'aria-expanded': isOpen ? 'true' : 'false',
                onClick: () => setCollapsed((prev) => ({ ...prev, [row.sessionId]: isOpen })),
              }, (isOpen ? '▾ ' : '▸ ') + (isOpen ? t('collapse') : t('expand')) + ' · ' + fmt(t('childrenCount'), { n: totalKids })) : null),
              h('details', {className:'stw-cruise-session-info'}, h('summary',null,t('railMetadata')),
                h('div', { className: 'stw-code' }, String(row.sessionId)),
                row.alias && row.title ? h('div', { className: 'stw-chip' }, String(row.title)) : null,
                h('div', { className: 'stw-row' },
                  modelLabelOf(row) ? h('span', { className: 'stw-chip' }, t('model') + ': ' + modelLabelOf(row)) : null,
                  row.updatedAt !== null && row.updatedAt !== undefined ? h('span', { className: 'stw-chip' }, formatTime(row.updatedAt)) : null),
                lines.map((line, i) => h('div', { key: 'pl-' + i, className: 'stw-chip' }, line)),
                row.outlineFirstLine ? h('div', { className: 'stw-chip' }, t('colOutline') + ': ' + String(row.outlineFirstLine)) : null),
              totalKids > 0 && isOpen ? renderChildTree(forest, row.sessionId) : null);
          };

          const renderSuggestions = () => {
            if (suggestions.length === 0 && suggestPool.length === 0) return null;
            return h('div', { className: 'stw-section' },
              suggestions.length > 0 ? h('div', { className: 'stw-hint' }, t('suggestions')) : null,
              suggestions.map((item) => h('div', { key: 'sg-' + item.sessionId, className: 'stw-row' },
                h('span', { className: 'stw-chip', style: { flex: '1 1 140px' } }, String(item.title || item.sessionId) + (item.reason ? ' · ' + String(item.reason) : '')),
                h('button', {
                  type: 'button', className: 'stw-btn stw-btn-primary', disabled: busy,
                  onClick: () => { void addWatch(item.sessionId); },
                }, t('accept')))),
              suggestPool.length > 0 ? h('div', { className: 'stw-section' },
                h('div', { className: 'stw-hint' }, t('suggestPoolTitle')),
                suggestPool.map((item) => h('div', { key: 'sp-' + item.sessionId, className: 'stw-row' },
                  h('span', { className: 'stw-chip', style: { flex: '1 1 140px' } }, String(item.title || item.sessionId) + (item.reason ? ' · ' + String(item.reason) : '')),
                  h('button', {
                    type: 'button', className: 'stw-btn', disabled: busy,
                    onClick: () => { void addWatch(item.sessionId); },
                  }, t('accept')),
                  h('button', {
                    type: 'button', className: 'stw-btn', disabled: busy,
                    onClick: () => { void dismissSuggestion(item.sessionId); },
                  }, t('dismiss'))))) : null);
          };

          // 0.4.0：飞书机器人区块（配置、连接状态、绑定码、推送、解绑）
          const renderFeishu = () => {
            if (!snapshot) return null;
            const fs = snapshot.feishu && typeof snapshot.feishu === 'object' ? snapshot.feishu : null;
            if (!fs) return null;
            const readOnly = Boolean(accessRef.current && accessRef.current.readOnly);
            const stateLabel = fs.state === 'connected' ? t('feishuConnected')
              : (fs.state === 'connecting' ? t('feishuConnecting')
                : (fs.state === 'error' ? t('feishuErrorState')
                  : (fs.state === 'unconfigured' ? t('feishuUnconfigured') : t('feishuStopped'))));
            const appIdValue = feishuAppIdDraft === null ? String(fs.appId || '') : String(feishuAppIdDraft);
            const domainValue = feishuDomainDraft === null ? String(fs.domain || 'feishu') : String(feishuDomainDraft);
            const bindCode = fs.bindCode && fs.bindCode.code ? String(fs.bindCode.code) : '';
            // 0.4.2：扫码创建机器人（设备注册）状态全部来自快照，不占新的 hook 槽位
            const fqr = fs.qr && typeof fs.qr === 'object' ? fs.qr : null;
            const qrStatus = fqr ? String(fqr.status || '') : '';
            const qrSvg = fqr && typeof fqr.svg === 'string' && isSafeQrSvg(fqr.svg) ? fqr.svg : '';
            const qrActive = qrStatus === 'starting' || qrStatus === 'waiting' || qrStatus === 'saving';
            const qrLink = fqr && typeof fqr.qrUrl === 'string' && qrActive ? fqr.qrUrl : '';
            const qrLabel = qrStatus === 'starting' ? t('feishuQrStarting')
              : qrStatus === 'waiting' ? t('feishuQrWaiting')
                : qrStatus === 'saving' ? t('feishuQrSaving')
                  : qrStatus === 'success' ? t('feishuQrSuccess')
                    : qrStatus === 'expired' ? t('feishuQrExpired')
                      : qrStatus === 'cancelled' ? t('feishuQrCancelled')
                        : qrStatus === 'failed' ? (t('feishuQrFailed') + String(fqr.error || ''))
                          : '';
            return h('div', { className: 'stw-section', 'aria-label': t('feishuTitle') },
              h('div', { className: 'stw-row' },
                h('span', { className: 'stw-section-title' }, t('feishuTitle')),
                h('span', { className: 'stw-space' }),
                h('span', { className: 'stw-chip' }, stateLabel),
                fs.sdkAvailable === false ? h('span', { className: 'stw-chip', style: { color: 'var(--dsw-alias-state-error-primary)' } }, t('feishuNoSdk')) : null),
              h('div', { className: 'stw-hint' }, t('feishuHint')),
              avatarControls(),
              fs.bot && fs.bot.openId ? h('div', { className: 'stw-hint' }, t('feishuBot') + '：' + String(fs.bot.name || '') + '（' + String(fs.bot.openId) + '）') : null,
              h('div', { className: 'stw-section', 'aria-label': t('feishuQrTitle') },
                h('div', { className: 'stw-strong' }, t('feishuQrTitle')),
                h('div', { className: 'stw-hint' }, t('feishuQrHint')),
                h('div', { className: 'stw-field' },
                  h('div', { className: 'stw-strong' }, t('feishuDomain')),
                  h('select', {
                    className: 'stw-select', value: domainValue, 'aria-label': t('feishuDomain'),
                    disabled: busy || readOnly || qrActive,
                    onChange: (event) => setFeishuDomainDraft(event && event.target ? String(event.target.value) : 'feishu'),
                  },
                  h('option', { value: 'feishu' }, t('feishuDomainFeishu')),
                  h('option', { value: 'lark' }, t('feishuDomainLark')))),
                qrSvg !== '' && (qrActive || qrStatus === 'expired')
                  ? h('div', { className: 'stw-qr', role: 'img', 'aria-label': t('feishuQrScanHint'), dangerouslySetInnerHTML: { __html: qrSvg } })
                  : null,
                qrLabel !== '' ? h('div', { className: qrStatus === 'success' ? 'stw-notice stw-notice-success' : 'stw-hint', role: 'status' }, qrLabel) : null,
                qrLink !== '' ? h('div', { className: 'stw-row' }, h('a', {
                  className: 'stw-link', href: qrLink, target: '_blank', rel: 'noreferrer',
                }, t('feishuQrLink'))) : null,
                h('div', { className: 'stw-row' },
                  qrActive
                    ? h('button', { type: 'button', className: 'stw-btn stw-btn-danger', disabled: busy || readOnly, onClick: () => { void cancelFeishuQr(); } }, t('feishuQrCancel'))
                    : h('button', {
                        type: 'button', className: 'stw-btn stw-btn-primary',
                        disabled: busy || readOnly,
                        onClick: () => { void startFeishuQr(); },
                      }, qrStatus === 'expired' || qrStatus === 'failed' || qrStatus === 'cancelled' ? t('feishuQrRefresh') : t('feishuQrStart')))),
              h('details', { className: 'stw-details' },
                h('summary', { className: 'stw-hint' }, t('feishuQrManual')),
                h('div', { className: 'stw-field' },
                  h('div', { className: 'stw-strong' }, t('feishuAppId')),
                  h('input', {
                    className: 'stw-input', type: 'text', value: appIdValue,
                    placeholder: t('feishuAppIdPlaceholder'), 'aria-label': t('feishuAppId'),
                    disabled: busy || readOnly,
                    onChange: (event) => setFeishuAppIdDraft(event && event.target ? String(event.target.value) : ''),
                  })),
                h('div', { className: 'stw-field' },
                  h('div', { className: 'stw-strong' }, t('feishuAppSecret')),
                  h('input', {
                    className: 'stw-input', type: 'password', autoComplete: 'off', value: feishuSecretDraft,
                    placeholder: fs.hasSecret ? t('feishuSecretSaved') : t('feishuAppSecretPlaceholder'),
                    'aria-label': t('feishuAppSecret'),
                    disabled: busy || readOnly,
                    onChange: (event) => setFeishuSecretDraft(event && event.target ? String(event.target.value) : ''),
                  }))),
              fs.lastError ? h('div', { className: 'stw-notice stw-notice-error', role: 'alert' }, String(fs.lastError)) : null,
              feishuError ? h('div', { className: 'stw-notice stw-notice-error', role: 'alert' }, String(feishuError)) : null,
              h('div', { className: 'stw-row' },
                h('button', {
                  type: 'button', className: 'stw-btn stw-btn-primary',
                  disabled: busy || readOnly || appIdValue.trim() === '',
                  onClick: () => { void saveFeishu(); },
                }, t('feishuSaveConnect')),
                h('button', { type: 'button', className: 'stw-btn', disabled: busy || readOnly || !fs.appId, onClick: () => { void reconnectFeishu(); } }, t('feishuReconnect')),
                h('button', { type: 'button', className: 'stw-btn', disabled: busy || readOnly || !fs.appId, onClick: () => { void disconnectFeishu(); } }, t('feishuDisconnect'))),
              h('div', { className: 'stw-section' },
                h('div', { className: 'stw-strong' }, fs.bound ? t('feishuBound') : t('feishuUnbound')),
                fs.bound ? h('div', { className: 'stw-code' }, String(fs.bound.openId || '')) : null,
                h('div', { className: 'stw-hint' }, t('feishuBindHint')),
                bindCode !== ''
                  ? h('div', { className: 'stw-row' },
                      h('span', { className: 'stw-code', style: { fontSize: '16px', letterSpacing: '1px' } }, bindCode),
                      h('span', { className: 'stw-hint' }, '「绑定 ' + bindCode + '」'))
                  : null,
                h('div', { className: 'stw-row' },
                  h('button', {
                    type: 'button', className: 'stw-btn stw-btn-primary',
                    disabled: busy || readOnly || !fs.appId || !fs.hasSecret,
                    onClick: () => { void generateFeishuBindCode(); },
                  }, t('feishuBindCode')),
                  fs.bound ? h('button', { type: 'button', className: 'stw-btn stw-btn-danger', disabled: busy || readOnly, onClick: () => { void unbindFeishu(); } }, t('feishuUnbind')) : null)),
              h('div', { className: 'stw-row' },
                h('button', {
                  type: 'button', className: 'stw-btn stw-btn-primary',
                  disabled: busy || readOnly || !fs.bound || fs.state !== 'connected',
                  onClick: () => { void pushFeishu(''); },
                }, t('feishuPush')),
                fs.bound && fs.state === 'connected' && selected ? h('button', {
                  type: 'button', className: 'stw-btn',
                  disabled: busy || readOnly,
                  onClick: () => { void pushFeishu(selected); },
                }, t('feishuPushDetail')) : null),
              h('div', { className: 'stw-hint' }, t('feishuResetHint')),
              h('div', { className: 'stw-row' },
                h('button', { type: 'button', className: 'stw-btn stw-btn-danger', disabled: busy || readOnly || !fs.appId, onClick: () => { setPendingAction({ kind: 'feishuReset' }); } }, t('feishuReset'))));
          };

          const renderShares = () => h('div', { className: 'stw-section' },
            h('div', { className: 'stw-strong' }, t('shareList')),
            access.mode==='owner' && shareQrPending ? h('div',{role:'status',className:'stw-hint'},'总管家请求展示分享二维码。请选择有效的分享并点击「显示二维码」。') : null,
            shares.length === 0 ? h('div', { className: 'stw-hint' }, t('shareNone')) : shares.map((share) => {
              if (!share || typeof share !== 'object') return null;
              const mode = share.sessionMode === 'write' ? t('shareModeShortWrite') : t('shareModeShortView');
              return h('div', { key: share.shareId || share.link, className: 'stw-share-item' },
                h('div', { className: 'stw-row' },
                  h('span', { className: 'stw-badge' }, mode),
                  h('span', { className: 'stw-code' }, String(share.shareId || ''))),
                share.link ? h('a', { className: 'stw-link', href: share.link, target: '_blank', rel: 'noreferrer' }, share.link) : null,
                h('div', { className: 'stw-row' },
                  share.link && share.shareId && access.mode==='owner' ? h('button', { type: 'button', className: 'stw-btn', disabled: busy, onClick: () => { void loadQr(share.shareId,share.link); } }, t('shareShowQr')) : null,
                  h('button', {
                    type: 'button', className: 'stw-btn stw-btn-danger', disabled: busy,
                    onClick: () => setPendingAction({ kind: 'shareStop', shareId: share.shareId, link: share.link || '' }),
                  }, t('shareStop'))),
                qr && qr.link === share.link && isSafeQrSvg(qr.svg)
                  ? h('div', { className: 'stw-qr', role: 'img', 'aria-label': t('scanTitle'), dangerouslySetInnerHTML: { __html: qr.svg } })
                  : null);
            }));

          const renderShareResult = () => {
            const result = shareResult;
            const failed = shareError;
            if (!result && !failed) return null;
            if (!result && failed) {
              return h('div', { className: 'stw-block stw-block-error' },
                h('div', { className: 'stw-strong' }, t('shareDiagTitle')),
                h('div', { className: 'stw-notice stw-notice-error', role: 'alert' }, String(failed.message || failed.diagnostic || '')),
                h('pre', { className: 'stw-pre' }, String(failed.diagnostic || '')),
                h('div', { className: 'stw-row' },
                  h('button', {
                    type: 'button', className: 'stw-btn stw-btn-primary', disabled: busy,
                    onClick: () => {
                      setShareError(null);
                      const mode = failed.mode === 'write' ? 'write' : 'view';
                      const ttl = typeof failed.ttlMinutes === 'number' ? failed.ttlMinutes : 720;
                      setPendingAction({ kind: 'share', mode, ttlMinutes: ttl });
                    },
                  }, t('shareRetry')),
                  h('button', {
                    type: 'button', className: 'stw-btn', disabled: shareDiagCopied,
                    onClick: () => {
                      const text = String(failed.diagnostic || failed.message || '');
                      try {
                        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
                          void navigator.clipboard.writeText(text).then(() => { if (aliveRef.current) setShareDiagCopied(true); }).catch(() => {});
                        }
                      } catch (_err) { /* 复制失败不阻断 */ }
                    },
                  }, shareDiagCopied ? t('shareCopied') : t('shareDiagCopy'))),
                h('div', { className: 'stw-hint' }, t('shareNoServiceHint')));
            }
            const caps = result.capabilities;
            const capsFailed = Boolean(caps && caps.ok === false);
            const warnings = Array.isArray(result.warnings) ? result.warnings : [];
            const badLink = !result.link;
            return h('div', { className: 'stw-block' + (capsFailed || warnings.length > 0 || badLink ? ' stw-block-warn' : '') },
              h('div', { className: 'stw-strong' }, t('shareCreated')),
              badLink
                ? h('div', { className: 'stw-notice stw-notice-warn' }, t('shareNoLink'))
                : h('a', { className: 'stw-link', href: result.link, target: '_blank', rel: 'noreferrer' }, result.link),
              h('div', { className: 'stw-chip' }, t('shareMode') + '：' + (result.mode === 'write' ? t('shareModeShortWrite') : t('shareModeShortView'))),
              h('div', { className: 'stw-chip' }, t('shareTtl') + '：' + String(result.ttlMinutes) + ' ' + t('minutesUnit')),
              capsFailed ? h('div', { className: 'stw-notice stw-notice-error', role: 'alert' },
                t('shareCapFail') + (caps.error ? errorMessage(caps.error) : (caps.plugin || ''))) : null,
              warnings.length > 0 ? h('div', { className: 'stw-notice stw-notice-warn', role: 'alert' },
                h('div', null, t('shareWarnTitle')),
                h('ul', { className: 'stw-share-warn' }, warnings.map((item, i) => h('li', { key: 'w-' + i }, String(item))))) : null,
              shareQrSvg
                ? h('div', { className: 'stw-qr', role: 'img', 'aria-label': t('scanTitle'), dangerouslySetInnerHTML: { __html: shareQrSvg } })
                : (!badLink && result.shareId && access.mode==='owner' ? h('div', { className: 'stw-row' },
                  h('button', { type: 'button', className: 'stw-btn', disabled: busy, onClick: () => { void loadQr(result.shareId,shareLink); } }, t('shareShowQr')),
                  h('span', { className: 'stw-hint' }, t('qrMissing'))) : null),
              !badLink && result.shareId && access.mode === 'owner' ? h('button', {
                type:'button', className:'stw-btn', disabled:busy || capsFailed,
                onClick:()=>feishuRun(()=>call('feishu.link',{shareId:result.shareId}), '已私发给绑定的飞书用户', t('feishuPushFail')),
              }, result.mode === 'write' ? '将可操作面板私发到飞书' : '将只读面板私发到飞书') : null,
              h('div', { className: 'stw-hint' }, t('shareLinkNote')));
          };

          const statusLabelOf = (status) => {
            const meta = STATUS_META[status] || { labelKey: 'status_cold' };
            return t(meta.labelKey);
          };

          const connLabel = () => {
            if (conn === 'live') return t('liveNote');
            if (conn === 'reconnecting') return t('reconnectNote');
            return t('pollingNote');
          };

          // ───────────── 渲染：详情 ─────────────

          // 轮次 key 优先用真实轮号（简洁/详细切换后仍稳定）；没有轮号时才退回位置
          const turnKeyOf = (turn, ti) => 't' + (turn.turn === null || turn.turn === undefined ? 'raw' + ti : String(turn.turn));

          const jumpToTurn = (key) => {
            activeTurnRef.current = key;
            setActiveTurn(key);
            chatForceRef.current = false;
            const el = chatBodyRef.current;
            if (!el || typeof el.querySelectorAll !== 'function') return;
            let targetNode = null;
            let nodes = null;
            try { nodes = el.querySelectorAll('[data-turn-key]'); } catch (_err) { return; }
            if (!nodes) return;
            for (const node of Array.isArray(nodes) ? nodes : Array.from(nodes)) {
              if (node && typeof node.getAttribute === 'function' && node.getAttribute('data-turn-key') === key) {
                targetNode = node;
                break;
              }
            }
            if (!targetNode) return;
            // 参照 DSH：只按当前滚动容器计算目标位置，不调用全局 scrollIntoView 滚外层页面。
            const targetTop = turnScrollTarget(el, targetNode, 24);
            if (targetTop !== null) el.scrollTop = targetTop;
            const atBottom = isChatAtBottom(el, CHAT_BOTTOM_THRESHOLD);
            chatStickRef.current = atBottom;
            syncToBottom(el);
            // 对齐参照 DSH acceptNavigation：高亮落在实际滚到的轮次（底部被夹紧时 → 最新轮），
            // 但跳转本身不抢走跟尾（followingTail 由是否贴底决定）。
            const landed = atBottom ? lastTurnFromScroll(el) : activeTurnFromScroll(el, chatReadingThreshold(el));
            if (landed) {
              activeTurnRef.current = landed;
              setActiveTurn(landed);
            }
          };

          const renderTurnRail = () => {
            // 与 DSH 原生 TurnNavigator 一致：少于两轮不显示导航轨道。
            if (visibleTurns.length < 2) return null;
            // 用户发起的轮次标红：用解析后的原始轮次判断（简洁/详细模式都不影响）
            const userTurnKeys = new Set();
            for (const turn of visibleTurns) {
              const hasUser = (Array.isArray(turn.blocks) ? turn.blocks : []).some((block) => block && block.kind === 'user');
              if (hasUser) userTurnKeys.add(turn.turn === null || turn.turn === undefined ? 'raw' : turn.turn);
            }
            // 0.3.10：滚动高亮时 activeTurn 为空或已不在当前可见轮里，默认高亮最新一轮（DSH 初始落点）。
            const visibleKeys = visibleTurns.map((turn, ti) => turnKeyOf(turn, ti));
            let effectiveActive = activeTurn;
            if (!visibleKeys.includes(effectiveActive) && visibleKeys.length > 0) effectiveActive = visibleKeys[visibleKeys.length - 1];
            // 预览气泡对齐到被悬停/聚焦的刻度：按钮 offsetTop 已含轨道内边距，再减去轨道自身的滚动量。
            const previewCenterOf = (event, ti) => {
              const btn = event && event.currentTarget;
              const host = btn && btn.parentElement;
              const base = btn && typeof btn.offsetTop === 'number'
                ? Number(btn.offsetTop) + (Number(btn.offsetHeight) || 10) / 2
                : 6 + ti * 10 + 5;
              const scroll = host && typeof host.scrollTop === 'number' ? Number(host.scrollTop) || 0 : 0;
              return base - scroll;
            };
            const railNodes = visibleTurns.map((turn, ti) => {
                const key = turnKeyOf(turn, ti);
                const tid = turn.turn === null || turn.turn === undefined ? 'raw' : turn.turn;
                const isUser = userTurnKeys.has(tid);
                const active = effectiveActive === key;
                const turnNumber = String(turn.turn ?? ti + 1);
                const preview = (turn.blocks.find(b=>b.kind==='user')?.text || '');
                const assistantText = (turn.blocks.find(b=>b.kind==='assistant')?.text || '').replace(/\s+/g, ' ').trim();
                return h('button', {
                  key: 'dot-' + key,
                  type: 'button',
                  className: 'stw-turn-dot' + (isUser ? ' stw-turn-dot-user' : '') + (active ? ' stw-turn-dot-active' : ''),
                  'aria-label': fmt(t('turnJump'), { turn: turnNumber }) + (isUser ? ' · ' + t('turnUserMark') : ''),
                  'aria-pressed': active ? 'true' : 'false',
                  'aria-current': active ? 'true' : undefined,
                  title: (fmt(t('turnTitle'), { n: turnNumber }) + (preview ? ' · ' + preview : '')).slice(0,120),
                  onPointerEnter: (event) => setRailPreview({ index: ti, center: previewCenterOf(event, ti) }),
                  onPointerLeave: () => setRailPreview((prev) => (prev && prev.index === ti ? null : prev)),
                  onFocus: (event) => setRailPreview({ index: ti, center: previewCenterOf(event, ti) }),
                  onBlur: () => setRailPreview((prev) => (prev && prev.index === ti ? null : prev)),
                  onClick: () => jumpToTurn(key),
                }, h('span', { className: 'stw-turn-dot-inner', 'aria-hidden': true }, turnNumber));
              });
            const previewIndex = railPreview && Number.isInteger(railPreview.index) ? railPreview.index : -1;
            const previewTurn = previewIndex >= 0 && previewIndex < visibleTurns.length ? visibleTurns[previewIndex] : null;
            let previewNode = null;
            if (previewTurn) {
              const prompt = (previewTurn.blocks.find(b=>b.kind==='user')?.text || '').replace(/\s+/g, ' ').trim();
              const response = (previewTurn.blocks.find(b=>b.kind==='assistant')?.text || '').replace(/\s+/g, ' ').trim();
              const promptNode = h('div', { className: 'stw-rail-preview-prompt' },
                (prompt || fmt(t('turnTitle'), { n: String(previewTurn.turn ?? previewIndex + 1) })).slice(0, 160));
              previewNode = h('div', {
                className: 'stw-rail-preview', role: 'tooltip',
                style: { top: (Number.isFinite(railPreview.center) ? railPreview.center : 6 + previewIndex * 10 + 5) + 'px' },
              }, promptNode, response ? h('div', { className: 'stw-rail-preview-response' }, response.slice(0, 300)) : null);
            }
            return h('div', { className: 'stw-turn-rail-wrap' },
              h('div', {
                className: 'stw-turn-rail', role: 'navigation', 'aria-label': t('turnRail'),
                onPointerLeave: () => setRailPreview(null),
              }, railNodes),
              previewNode);
          };

          // 0.3.5：子会话往来挂在「触发它的管家气泡」上，而不是单独成块。
          // 同一个轮次里的最后一条助手气泡承接该轮的往来卡片；旧数据（sent 没有 turn）挂到可见的最新一轮。
          const markdownCache = React.useMemo(()=>new Map(),[activeDetail,showTools]);
          const renderTurn = (turn, ti) => {
            const roleLabel = (kind) => {
              if (kind === 'user') return t('roleUser');
              if (kind === 'assistant') return t('roleAssistant');
              if (kind === 'tool') return t('roleTool');
              return '';
            };
            const base = turnKeyOf(turn, ti);
            const blockKey = (bi) => base + '-b' + bi;
            const lastAssistantIndex = turn.blocks.reduce((last, block, bi) => (block && block.kind === 'assistant' ? bi : last), -1);
            // 0.3.4：不再显示「第 N 轮 / 纯文本」标题；轮次只体现在侧边小方块上。
            return h('div', { key: 'turn-' + base, className: 'stw-turn', 'data-turn-key': base },
              turn.blocks.map((block, bi) => {
                if (block.kind === 'user' || block.kind === 'assistant') {
                  // 0.3.8：对话气泡不再折叠，始终渲染完整文本（全文留在 DOM 里，不截断、不丢字）
                  const key = blockKey(bi);
                  const isUser = block.kind === 'user';
                  // 只有正在看总管家自己的对话时才挂总管家头像；看子会话时不冒用管家头像
                  const showAvatar = !isUser && Boolean(stewardId && selected === stewardId);
                  // 聊天软件口径：用户消息在右、管家消息在左；双方不显示昵称；管家气泡旁带头像；
                  // 管家消息做 Markdown 安全渲染，用户消息保持纯文本。
                  if(!isUser && !markdownCache.has(key)) markdownCache.set(key,renderMarkdown(block.text,'md-'+key));
                  const bubbleBody = isUser
                    ? h('div', { className: 'stw-msg-body' }, block.text)
                    : h('div', { className: 'stw-msg-body stw-md' }, ...markdownCache.get(key));
                  const attached = !isUser && bi === lastAssistantIndex
                    ? interactionsForTurn(turn.turn, true, true)
                    : [];
                  return h('div', { key: 'b-' + bi, title:block.at ? new Date(block.at).toLocaleString() : undefined, className: 'stw-msg-row stw-msg-row-' + block.kind },
                    showAvatar ? h('span', { className: 'stw-msg-avatar' }, renderAvatar(stewardAvatar, 'sm')) : null,
                    h('div', { className: 'stw-msg stw-msg-' + block.kind + (attached.length > 0 ? ' stw-msg-has-interactions' : '') },
                      bubbleBody,
                    attached.length > 0
                      ? h('div', { className: 'stw-interactions', role: 'group', 'aria-label': t('interactionsTitle') },
                          h('div', { className: 'stw-interactions-cap' }, t('interactionsTitle')),
                          attached.map((item, index) => renderInteractionCard(item, index, base)))
                      : null));
                }
                if (block.kind === 'system-injection') {
                  // FR-4：系统注入独立成块、默认折叠；用独立标签样式，不与用户正文混在一起
                  const key = 'sys-' + blockKey(bi);
                  const full = expandedBlocks[key] === true;
                  const label = fmt(t('sysInjectLines'), { n: String(block.lineCount || 1) });
                  return h('div', { key: 'b-' + bi, className: 'stw-msg stw-msg-sys', 'data-kind': 'system-injection' },
                    h('button', {
                      type: 'button', className: 'stw-msg-sys-head', 'aria-expanded': full ? 'true' : 'false',
                      onClick: () => setExpandedBlocks((prev) => ({ ...prev, [key]: !full })),
                    }, (full ? '▾ ' : '▸ ') + (block.lineCount > 1 ? label : t('sysInject'))),
                    full ? h('pre', { className: 'stw-pre', style: { background: 'transparent', padding: '0 8px 6px' } }, block.text) : null);
                }
                if (block.kind === 'auto-notify') {
                  // 0.3.6：自动通知是插件发给总管家的内部提示，不是用户发言，也不是管家回复。
                  // 不靠左也不靠右：一条居中的折叠提示条，默认只显示「N 个子会话完成了任务」，点开看全文。
                  const key = 'notify-' + blockKey(bi);
                  const full = expandedBlocks[key] === true;
                  const count = parseAutoNotifyCount(block.text);
                  const title = fmt(t('autoNotifyTitlePlural'), { n: String(count) });
                  return h('div', { key: 'b-' + bi, className: 'stw-notify', 'data-kind': 'auto-notify' },
                    h('button', {
                      type: 'button', className: 'stw-notify-head', 'aria-expanded': full ? 'true' : 'false',
                      'aria-label': full ? t('autoNotifyCollapse') : t('autoNotifyExpand'),
                      onClick: () => setExpandedBlocks((prev) => ({ ...prev, [key]: !full })),
                    }, (full ? '▾ ' : '▸ ') + title),
                    full ? h('pre', { className: 'stw-notify-body' }, block.text) : null);
                }
                if (block.kind === 'tool') {
                  return h('div', { key: 'b-' + bi, className: 'stw-msg stw-msg-tool' },
                    h('div', { className: 'stw-msg-who' }, roleLabel('tool')),
                    h('div', { className: 'stw-pre', style: { background: 'transparent', padding: '0' } }, block.text));
                }
                if (block.kind === 'result') {
                  const failed = block.text.indexOf('✗') === 0;
                  return h('div', { key: 'b-' + bi, className: 'stw-msg-result', style: failed ? { color: 'var(--dsw-alias-state-error-primary)' } : undefined }, block.text);
                }
                if (block.kind === 'note') return h('div', { key: 'b-' + bi, className: 'stw-msg-note' }, block.text);
                return h('div', { key: 'b-' + bi, className: 'stw-msg-text' }, block.text);
              }));
          };

          // 乐观发送的气泡（FR-6）：发送后立刻出现；pending「发送中…」；failed 标红 + 重试/关闭
          const renderOptimistic = () => {
            const list = selected && Array.isArray(optimistic[selected]) ? optimistic[selected] : [];
            if (list.length === 0) return null;
            const sessionId = selected;
            return h('div', { className: 'stw-section stw-optimistic' },
              list.map((item) => h('div', {
                key: item.id,
                className: 'stw-msg-row stw-msg-row-user',
                role: 'log', 'aria-label': t('roleUser'),
              },
                h('div', { className: 'stw-msg stw-msg-user stw-msg-pending' + (item.status === 'failed' ? ' stw-msg-failed' : '') },
                  h('div', { className: 'stw-msg-body' }, String(item.text || '')),
                  h('div', { className: 'stw-msg-note' }, item.status === 'pending' ? t('msgPending') : item.status === 'sent' ? t('askSent') : t('msgFailed')),
                  item.status === 'failed'
                    ? h('div', { className: 'stw-row' },
                      h('button', { type: 'button', className: 'stw-btn', disabled: busy, onClick: () => { void retryOptimistic(sessionId, item); } }, t('retrySend')),
                      h('button', { type: 'button', className: 'stw-btn', disabled: busy, onClick: () => dismissOptimistic(sessionId, item.id) }, t('close')))
                    : null)),
              ));
          };

          // 0.3.5：总管家对子会话的往来卡片不再单独成块，而是追加到触发它的那条管家气泡里。
          // 每个目标会话一张卡片，默认收起，点标题展开看「发过去的内容」和「子会话返回的内容」。
          const renderInteractionCard = (item, index, turnTag) => {
            if (!item || typeof item !== 'object' || !item.sessionId) return null;
            const targetId = String(item.sessionId);
            const sent = Array.isArray(item.sent) ? item.sent : [];
            const reply = item.reply && typeof item.reply.text === 'string' && item.reply.text.trim() !== '' ? item.reply : null;
            const cardKey = 'int-' + turnTag + '-' + targetId;
            const open = expandedBlocks[cardKey] === true;
            const actionLabel = (action) => {
              const key = 'interactionAction_' + String(action || '');
              const label = t(key);
              return label === key ? String(action || '') : label;
            };
            return h('div', { key: 'interaction-' + turnTag + '-' + targetId + '-' + index, className: 'stw-interaction' },
              h('button', {
                type: 'button', className: 'stw-interaction-head', 'aria-expanded': open ? 'true' : 'false',
                'aria-label': (open ? '▾ ' : '▸ ') + String(item.display || targetId),
                onClick: () => setExpandedBlocks((prev) => ({ ...prev, [cardKey]: !open })),
              },
              h('span', { className: 'stw-interaction-name' }, (open ? '▾ ' : '▸ ') + String(item.display || targetId)),
              h('span', { className: 'stw-chip' }, fmt(t('interactionCount'), { n: sent.length })),
              h('span', { className: 'stw-chip' }, reply ? t('interactionReplyHas') : t('interactionReplyNone'))),
              open
                ? h('div', { className: 'stw-interaction-body' },
                    h('div', { className: 'stw-interaction-label' }, t('interactionSent')),
                    sent.map((entry, si) => h('div', { key: 'sent-' + si, title:entry.at ? new Date(entry.at).toLocaleString() : undefined, className: 'stw-msg stw-msg-user' },
                      h('div', { className: 'stw-interaction-label' },
                        actionLabel(entry.action) + (entry.failed ? ' · ' + t('interactionFailed') : '')
                        + (typeof entry.at === 'number' ? ' · ' + formatTime(entry.at) : '')),
                      h('div', { className: 'stw-msg-body' }, String(entry.text || '')),
                      entry.error ? h('div', { className: 'stw-msg-note', style: { color: 'var(--dsw-alias-state-error-primary)' } }, String(entry.error)) : null)),
                    h('div', { className: 'stw-interaction-label' }, t('interactionReply')),
                    h('div', { title:reply?.at ? new Date(reply.at).toLocaleString() : undefined, className: 'stw-msg stw-msg-assistant' },
                      reply
                        ? h('div', { className: 'stw-msg-body' }, reply.text)
                        : h('div', { className: 'stw-msg-note' }, t('interactionNoReply')),
                      reply && typeof reply.at === 'number'
                        ? h('div', { className: 'stw-msg-note' }, formatTime(reply.at))
                        : null),
                    nativeAvailable()
                      ? h('div', { className: 'stw-row' },
                          h('button', {
                            type: 'button', className: 'stw-btn',
                            onClick: () => { if (!openSession(targetId)) setNotice({ tone: 'warn', text: t('openUnavailable') }); },
                          }, t('interactionOpen')))
                      : null)
                : null);
          };

          // 0.3.5：往来归属到触发的轮次；旧数据没有 turn 字段时挂到最新一轮。
          const interactionsForTurn = (turnNo, isAssistant, isLastAssistant) => {
            if (!isAssistant || !isLastAssistant) return [];
            const list = detail && detail.sessionId === selected && Array.isArray(detail.interactions) ? detail.interactions : [];
            if (list.length === 0) return [];
            const hasTurnInfo = list.some((group) => group && Array.isArray(group.sent) && group.sent.some((entry) => entry && typeof entry.turn === 'number'));
            if (hasTurnInfo) {
              if (typeof turnNo !== 'number') return [];
              return list.filter((group) => group && Array.isArray(group.sent) && group.sent.some((entry) => entry && entry.turn === turnNo));
            }
            const lastVisible = visibleTurns.length > 0 ? visibleTurns[visibleTurns.length - 1].turn : null;
            if (typeof lastVisible === 'number' && turnNo !== lastVisible) return [];
            return list;
          };

          // 0.3.5：会话的元信息 / 操作 / 头像 / 提纲 / 模型全部迁到「设置」标签页；
          // 对话页只保留聊天、待答提示和发送框。
          const renderSessionSettings = () => {
            const orchestrationBlock = tab==='settings' && stewardId && localOrchestrationOwner(access)
              ? cruiseCard('orchestration',h(OwnerOrchestration,{key:'orchestration-settings:'+stewardId,sid:stewardId,access,compact:false,t})) : null;
            // 0.3.13：自动生成提纲与汇总的开关（全局设置；没选中会话时也能改）
            const generationRow = (kind, label) => {
              const selected = generation[kind]?.selection;
              const hit = selected && modelOptions.find(o=>o.provider===selected.provider && o.model===selected.model);
              const completion = kind === 'completion';
              const disabled = busy || access.readOnly || !snapshot || (completion && access.mode !== 'owner');
              return h('div',{className:'stw-generation-row'+(completion?' stw-cruise-completion':''),key:kind,'data-stw-generation':kind},
                h('div',{className:'stw-row'},
                  h('strong',null,label),
                  h('span',{className:'stw-space'}),
                  completion ? h('span',{className:'stw-cruise-completion-badge'},t('railCompletionScope')) : h('label',{className:'stw-row'},
                    h('input',{type:'checkbox',checked:autoFor(kind),disabled,'aria-label':'自动生成'+label,
                      onChange:e=>saveGeneration(kind,{auto:e.target.checked})}),
                    '自动生成')),
                h('select',{className:'stw-select','aria-label':label+'生成模型',disabled,
                  'aria-describedby':completion?'stw-completion-model-help':undefined,
                  value:hit?.value || (selected?'missing':''),
                  onChange:e=>{
                    const option = modelOptions.find(o=>o.value===e.target.value);
                    void saveGeneration(kind,{selection:option?{provider:option.provider,model:option.model}:null});
                  }},
                  h('option',{value:''},completion?t('railCompletionDefault'):kind==='outline'?'跟随目标会话模型':'跟随总管家模型'),
                  selected && !hit ? h('option',{value:'missing',disabled:true},
                    selected.provider+'/'+selected.model+(catalog?'（目录中不可用）':'')) : null,
                  modelOptions.map(o=>h('option',{key:o.value,value:o.value},o.label))),
                completion && selected ? h('small',{className:'stw-cruise-model-ident',title:selected.provider+'/'+selected.model},selected.provider+'/'+selected.model) : null,
                completion ? h('p',{id:'stw-completion-model-help',className:'stw-hint'},t('railCompletionHelp')) : null);
            };
            const autoDigestBlock = h('div', { className: 'stw-settings-section' },
              h('div',{className:'stw-row'},
                h('strong',{className:'stw-section-title'},'生成模型'),
                h('span',{className:'stw-space'}),
                h('button',{type:'button',className:'stw-btn',onClick:()=>void loadCatalog()},'刷新模型目录')),
              h('div',{className:'stw-hint'},'修改后立即保存，对所有会话生效。手动与自动生成使用同一选择，不改变对话模型。关闭时间线自动生成后，仍保留任务记录和回复摘录。'),
              catalogError ? h('div',{role:'alert'},t('modelCatalogFail')+catalogError) :
                !catalog ? h('div',{className:'stw-hint'},t('loading')) :
                !modelOptions.length ? h('div',{className:'stw-hint'},t('modelCatalogEmpty')) : null,
              h('div',{className:'stw-generation-grid'},
                generationRow('timeline','时间线'),generationRow('outline','提纲'),generationRow('summary','汇总')),
              generationRow('completion','任务完成总结'),
              h('div', { className: 'stw-row' },
                h('span', { className: 'stw-section-title' }, t('autoDigestTitle')),
                h('span', { className: 'stw-chip' }, autoFor('outline') !== autoFor('summary') ? '部分开启' : autoDigestEnabled ? t('autoDigestOn') : t('autoDigestOff')),
                h('button', {
                  type: 'button',
                  className: 'stw-btn' + (autoDigestEnabled ? ' stw-btn-danger' : ' stw-btn-primary'),
                  disabled: busy || Boolean(accessRef.current && accessRef.current.readOnly),
                  onClick: () => { void saveGeneration('both', {enabled:!autoDigestEnabled}); },
                }, autoDigestEnabled ? t('autoDigestDisable') : t('autoDigestEnable'))),
              h('div', { className: 'stw-hint' }, t('autoDigestHint')),
              h('label',{className:'stw-row'},'定时巡查通知',
                h('select',{className:'stw-select','aria-label':'定时巡查通知',value:snapshot?.settings?.patrolNotify||'exceptions',
                  disabled:busy||accessRef.current?.readOnly||access.mode!=='owner',
                  onChange:e=>run(async()=>applySnapshot(await call('settings.patrol',{mode:e.target.value})))},
                  h('option',{value:'exceptions'},'仅异常、恶化与恢复'),
                  h('option',{value:'all'},'每轮通知'))),
              h('div',{className:'stw-hint'},'仅对实际定时巡查生效；正常结果保留在历史中，结论未知不会被当作正常。真实交付与待拍板仍通知。'));
            if (!selectedRow) {
              return h('div', { className: 'stw-settings-page stw-cruise-page' },
                cruiseHeader('02', t('railSettings'), t('railSettingsSub')),
                cruiseGroup('global', t('railGlobalGroup'), cruiseCard('generation', autoDigestBlock), orchestrationBlock),
                cruiseGroup('session', t('railSessionGroup'), h('div', { className: 'stw-tab-empty' },
                  h('div', { className: 'stw-note' }, t('settingsHint')),
                  h('div', { className: 'stw-row' },
                    h('button', { type: 'button', className: 'stw-btn stw-btn-primary', onClick: () => setTab('list') }, t('tabList'))))));
            }
            const row = selectedRow;
            const display = row ? (row.display || row.alias || row.title || row.sessionId) : String(selected || '');
            const isSteward = Boolean(stewardId && selected === stewardId);
            // 0.3.14：子代理会话（origin === 'subagent'）改模型只改它自己，不改全局默认
            const rowIsSubagent = Boolean(row && row.origin === 'subagent');
            const canOpen = nativeAvailable() && row && row.sessionId;
            const detailIsForSelected = Boolean(detail && detail.sessionId === selected);
            const outline = detailIsForSelected && detail.outline ? detail.outline : null;
            const outlineMeta = outline
              ? 'v' + (outline.revision !== undefined ? outline.revision : '?') + ' · ' + formatIsoTime(outline.generatedAt) + (outline.generatedBy ? ' · ' + String(outline.generatedBy) : '')
              : t('outlineEmpty');
            const readOnly = Boolean(accessRef.current && accessRef.current.readOnly);
            const actions = h('div', { className: 'stw-row' },
              h('button', {
                type: 'button', className: 'stw-btn',
                disabled: busy || !canOpen,
                title: canOpen ? undefined : t('openUnavailable'),
                onClick: () => { if (!canOpen) { setNotice({ tone: 'warn', text: t('openUnavailable') }); return; } if (!openSession(selected)) setNotice({ tone: 'warn', text: t('openUnavailable') }); },
              }, t('open')),
              selectedIsTop ? h('button', { type: 'button', className: 'stw-btn', disabled: busy, onClick: () => { void togglePin(row); } }, row.pinned ? t('unpin') : t('pin')) : null,
              renameButton(row),
              selectedIsTop && !renaming ? h('button', { type: 'button', className: 'stw-btn', disabled: busy, onClick: () => { setRenameDraft(row.alias || ''); setRenaming(true); } }, t('rename')) : null,
              selectedIsTop ? h('button', { type: 'button', className: 'stw-btn stw-btn-danger', disabled: busy, onClick: () => setPendingAction({ kind: 'unwatch', sessionId: row.sessionId, display: String(display) }) }, t('unwatch')) : null,
              h('button', {
                type: 'button', className: 'stw-btn' + (isSteward ? '' : ' stw-btn-primary'), disabled: busy,
                onClick: () => setPendingAction({ kind: 'adopt', sessionId: row.sessionId, clear: isSteward, display: String(display) }),
              }, isSteward ? t('adoptCancel') : t('adopt')),
              selectedIsTop && !canOpen ? h('div', { className: 'stw-hint' }, t('openUnavailable')) : null,
              !selectedIsTop ? h('div', { className: 'stw-hint' }, t('childNoWatchOps')) : null,
              renaming ? h('div', { className: 'stw-section' },
                h('input', {
                  className: 'stw-input', type: 'text', value: renameDraft, placeholder: t('aliasPlaceholder'), 'aria-label': t('aliasPlaceholder'),
                  onChange: (event) => setRenameDraft(event && event.target ? String(event.target.value) : ''),
                  onKeyDown: (event) => { if (event && event.key === 'Enter') { void saveRename(row); } },
                }),
                h('div', { className: 'stw-row' },
                  h('button', { type: 'button', className: 'stw-btn stw-btn-primary', disabled: busy, onClick: () => { void saveRename(row); } }, t('renameSave')),
                  h('button', { type: 'button', className: 'stw-btn', disabled: busy, onClick: () => { setRenaming(false); setRenameDraft(''); } }, t('cancel')))) : null);
            const metaBlock = h('div', { className: 'stw-settings-section' },
              h('div', { className: 'stw-section-title' }, t('settingsTitle') + ' · ' + String(display)),
              h('div', { className: 'stw-row' },
                modelLabelOf(row) ? h('span', { className: 'stw-chip' }, t('model') + '：' + modelLabelOf(row)) : null,
                row.cwd ? h('span', { className: 'stw-code' }, String(row.cwd)) : null,
                row.updatedAt !== null && row.updatedAt !== undefined ? h('span', { className: 'stw-chip' }, t('colTime') + '：' + formatTime(row.updatedAt)) : null),
              h('div', { className: 'stw-code' }, String(row.sessionId)),
              actions);
            const avatarBlock = isSteward
              ? h('div', { className: 'stw-settings-section' },
                  h('div', { className: 'stw-section-title' }, t('avatarTitle')),
                  h('div', { className: 'stw-row' },
                    renderAvatar(stewardAvatar, 'md'),
                    h('div', { className: 'stw-hint', style: { flex: '1 1 160px' } }, t('avatarHint'))),
                  access.readOnly ? null : h('div', { className: 'stw-section' },
                    h('div', { className: 'stw-row' },
                      h('label', { className: 'stw-btn' + (busy || avatarBusy ? ' stw-disabled' : '') },
                        t('avatarPick'),
                        h('input', {
                          type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif',
                          className: 'stw-visually-hidden', disabled: busy || avatarBusy,
                          'aria-label': t('avatarPick'),
                          onChange: (event) => {
                            const input = event && event.target;
                            const file = input && input.files && input.files[0];
                            void pickAvatarFile(file, input);
                          },
                        })),
                      h('input', {
                        className: 'stw-input', type: 'text', style: { flex: '1 1 160px', width: 'auto' },
                        value: avatarDraft, placeholder: t('avatarPlaceholder'), 'aria-label': t('avatarTitle'),
                        disabled: busy || avatarBusy,
                        onChange: (event) => { setAvatarError(null); setAvatarDraft(event && event.target ? String(event.target.value) : ''); },
                      })),
                    h('div', { className: 'stw-row' },
                      h('button', {
                        type: 'button', className: 'stw-btn stw-btn-primary',
                        disabled: busy || avatarBusy || avatarDraft.trim() === '',
                        onClick: () => { void saveAvatar(avatarDraft); },
                      }, avatarBusy ? t('refreshing') : t('avatarSave')),
                      stewardAvatar !== '' ? h('button', {
                        type: 'button', className: 'stw-btn stw-btn-danger', disabled: busy || avatarBusy,
                        onClick: () => { void saveAvatar(''); },
                      }, t('avatarClear')) : null),
                    avatarControls(),
                    avatarError !== null ? h('div', { className: 'stw-notice stw-notice-error', role: 'alert' }, String(avatarError)) : null,
                    h('div', { className: 'stw-hint' }, t('avatarHint')))) : null;
            const outlineBlock = h('div', { className: 'stw-settings-section' },
              h('div', { className: 'stw-section-title' }, t('outlineTitle')),
              h('div', { className: 'stw-chip' }, outlineMeta),
              outlineDirty ? h('div', { className: 'stw-chip', style: { color: 'var(--dsw-alias-state-warn-primary)' } }, '● ' + t('outlineDirty')) : null,
              h('textarea', {
                className: 'stw-textarea', rows: 6, value: outlineDraftText, placeholder: t('outlineEmpty'), 'aria-label': t('outlineTitle'),
                style: { minHeight: '110px' },
                onChange: (event) => editOutline(event && event.target ? String(event.target.value) : ''),
              }),
              h('div', { className: 'stw-row' },
                h('button', { type: 'button', className: 'stw-btn', disabled: busy || outlineDrafting || outlineSaving, onClick: () => { void draftOutline(); } }, outlineDrafting ? t('outlineDrafting') : t('outlineDraft')),
                h('button', {
                  type: 'button', className: 'stw-btn stw-btn-primary',
                  disabled: busy || outlineSaving || outlineDrafting || outlineDraftText.trim() === '',
                  onClick: () => { void saveOutline(); },
                }, outlineSaving ? t('outlineSaving') : t('outlineSave'))));
            const modelBlock = h('div', { className: 'stw-settings-section' },
              h('div', { className: 'stw-section-title' }, t('model')),
              catalogError !== null ? h('div', { className: 'stw-notice stw-notice-error', role: 'alert' }, t('modelCatalogFail') + String(catalogError)) : null,
              catalog === null && catalogError === null ? h('div', { className: 'stw-hint' }, t('loading')) : null,
              catalog !== null && modelOptions.length === 0 ? h('div', { className: 'stw-hint' }, t('modelCatalogEmpty')) : null,
              row.pendingModel ? h('div',{className:'stw-hint'},'本轮结束后切换到 '+row.pendingModel.model) : null,
              h('input',{className:'stw-input',type:'search',placeholder:'搜索模型或服务商',value:searchModel,onChange:e=>{setSearchModel(e.target.value);setTargetModel('');}}),
              h('label',{className:'stw-row'},h('input',{type:'checkbox',checked:interrupt,disabled:readOnly||busy,onChange:e=>setInterrupt(e.target.checked)}),'强制打断当前回复后切换（默认等待本轮结束）'),
              modelOptions.length > 0 ? h('div', { className: 'stw-field' },
                h('select', {
                  className: 'stw-select', value: targetModel, 'aria-label': t('modelPick'),
                  disabled: busy || modelOptions.length === 0 || readOnly,
                  onChange: (event) => setTargetModel(event && event.target ? String(event.target.value) : ''),
                },
                h('option', { value: '' }, t('modelPick')),
                modelOptions.filter(o=>(o.label+' '+o.provider+'/'+o.model).toLowerCase().includes(searchModel.trim().toLowerCase())).map((option) => h('option', { key: option.value, value: option.value }, option.label)))) : null,
              h('div', { className: 'stw-row' },
                h('button', {
                  type: 'button', className: 'stw-btn stw-btn-primary', disabled: busy || targetModel === '' || readOnly,
                  onClick: () => {
                    const hit = modelOptions.find((option) => option.value === targetModel);
                    if (!hit) return;
                    setPendingAction({ kind: 'model', interrupt, sessionId: selected, provider: hit.provider, model: hit.model, display: String(display), subagent: rowIsSubagent });
                  },
                }, t('modelSet'))),
              h('div', { className: 'stw-hint' }, rowIsSubagent ? t('modelSubagentWarn') : t('modelGlobalWarn')));
            return h('div', { className: 'stw-settings-page stw-cruise-page' },
              cruiseHeader('02', t('railSettings'), t('railSettingsSub')),
              cruiseGroup('session', t('railSessionGroup'), cruiseCard('identity',metaBlock), cruiseCard('model',modelBlock), cruiseCard('outline',outlineBlock)),
              cruiseGroup('global', t('railGlobalGroup'), cruiseCard('generation',autoDigestBlock), orchestrationBlock),
              avatarBlock ? cruiseGroup('avatar', t('railAppearanceGroup'), cruiseCard('avatar',avatarBlock)) : null);
          };

          const renderDetail = () => {
            if (!selectedRow && !detailLoading) {
              return h('div', { className: 'stw-section' },
                h('div', { className: 'stw-row' },
                  h('button', { type: 'button', className: 'stw-btn stw-back', onClick: backToList }, t('back'))),
                h('div', { className: 'stw-note' }, t('notFound') + ' · ' + String(selected || '')),
                h('div', { className: 'stw-row' },
                  h('button', { type: 'button', className: 'stw-btn', disabled: busy || refreshing, onClick: () => { void refresh(); } }, t('retry'))));
            }
            const row = selectedRow;
            const display = row ? (row.display || row.alias || row.title || row.sessionId) : String(selected || '');
            const isSteward = Boolean(stewardId && selected === stewardId);
            const canOpen = nativeAvailable() && row && row.sessionId;
            const detailIsForSelected = Boolean(detail && detail.sessionId === selected);
            const readOnly = Boolean(accessRef.current && accessRef.current.readOnly);
            const transcriptBlock = h('div', { className: 'stw-chat-block' },
              h('div', { className: 'stw-row' },
                h('span', { className: 'stw-section-title', style: { flex: '1 1 160px' } }, t('detail')),
                detailLoading ? h('span', { className: 'stw-chip', role: 'status' }, t('refreshing')) : null),
              detailIsForSelected ? renderUsage(detail.usage) : null,
              detailIsForSelected && detail.truncated ? h('div', { className: 'stw-notice stw-notice-warn' }, t('truncated')) : null,
              // 0.3.3：简洁 / 详细两档，默认简洁
              h('div', { className: 'stw-mode-toggle', role: 'group', 'aria-label': t('detailMode') },
                h('button', {
                  type: 'button', className: 'stw-mode-btn' + (showTools ? '' : ' stw-mode-btn-active'),
                  'aria-pressed': showTools ? 'false' : 'true', onClick: () => setDetailMode(false),
                }, t('detailSimple')),
                h('button', {
                  type: 'button', className: 'stw-mode-btn' + (showTools ? ' stw-mode-btn-active' : ''),
                  'aria-pressed': showTools ? 'true' : 'false', onClick: () => setDetailMode(true),
                }, t('detailFull'))),
              h('div', { className: 'stw-hint' }, t('detailModeHint')),
              isSteward&&snapshot?.settings?.lastSupervisorFailover?.sessionId===stewardId?h('small',{role:'status'},'最近一次兜底：'+snapshot.settings.lastSupervisorFailover.from+' → '+snapshot.settings.lastSupervisorFailover.to+'（第 '+snapshot.settings.lastSupervisorFailover.turn+' 轮）'):null,
              isSteward&&access.mode==='owner'&&modelReply?.sessionId===selected?h('pre',{className:'stw-section',role:'status'},modelReply.message):null,
              isSteward && tab==='chat' && localOrchestrationOwner(access)?h(OwnerOrchestration,{key:'orchestration-receipt:'+stewardId,sid:stewardId,access,compact:true,t}):null,
              isSteward&&access.mode==='owner'?h(OwnerImages,{key:'owner-images:'+stewardId,sid:stewardId,rows:snapshot?.rows||[],canSendFeishu:!!(snapshot?.feishu?.bound||snapshot?.settings?.feishu?.boundOpenId)}):null,
              isSteward&&access.mode==='owner'&&reportList.length?h('section',{className:'stw-section'},h('strong',null,'子会话报告'),reportList.map(r=>h('div',{className:'stw-row',key:r.id},
                h('span',null,r.relative+' · '+({pending:'待你确认',checking:'校验中',ready:'已就绪',sent:'飞书已受理；是否可见请到私聊确认','redaction-notifying':'本机拦截原件；等待失败提示回执','redaction-sending':'只提交本机复查通过的脱敏副本','redacted-submitted':'飞书已受理脱敏副本；原件未发送',blocked:'本机检查拦截；请人工核对或脱敏后重新交付','delivery-unknown':'飞书未确认，请勿重复发送','delivery-rejected':'飞书明确拒绝；未自动重发'}[r.status]||r.status)),
                r.localGate==='blocked-original'&&r.notice==='unknown'?h('small',{role:'status'},'未确认飞书提示回执；没有发送附件。'):null,
                r.status==='pending'?h('button',{type:'button',disabled:busy,onClick:()=>reportAction(r.id,'approve')},r.toFeishu?'确认交付至原飞书私聊':'允许读取到本机面板'):null,
                r.imageId?h('small',null,'在「图片 · 收发与转交」预览或转发'):['sent','ready','redacted-submitted','delivery-unknown'].includes(r.status)?h('button',{type:'button',onClick:()=>reportAction(r.id,'download')},r.localGate==='derivative-only'?'下载脱敏副本':'下载附件'):null))):null,
              // 0.3.10：更早的上下文在对话顶部加载（拉到最上面才看得到按钮）
              hasMoreTurns ? h('div', { className: 'stw-row stw-chat-older' },
                h('button', { type: 'button', className: 'stw-btn', disabled: detailLoading, onClick: loadMoreTurns }, t('loadMore')),
                totalTurns !== null ? h('span', { className: 'stw-chip' }, fmt(t('turnsShown'), { shown: shownTurns, total: totalTurns })) : null) : null,
              visibleTurns.length === 0
                ? h('div', { className: 'stw-section' },
                    h('div', { className: 'stw-hint' }, t('noTurns')),
                    renderOptimistic())
                : h('div', { className: 'stw-chat-area' },
                    renderTurnRail(),
                    h('div', { className: 'stw-chat-list' }, visibleTurns.map(renderTurn), renderOptimistic())));

            const composer = h('div', { className: 'stw-composer' },
              h('div', { className: 'stw-row' },
                h('span', { className: 'stw-hint', style: { flex: '1 1 auto' } }, t('askTitle')),
                h('span', { className: 'stw-hint' }, t('askEnterHint'))),
              h('textarea', {
                className: 'stw-textarea stw-composer-input', rows: 2, value: askText, placeholder: t('askPlaceholder'), 'aria-label': t('askTitle'),
                disabled: readOnly || busy,
                onChange: (event) => setAskText(event && event.target ? String(event.target.value) : ''),
                onKeyDown: (event) => {
                  if (!event || event.key !== 'Enter') return;
                  // 输入法选字期间按 Enter 是确认候选词，不发送
                  const composing = Boolean(event.isComposing || (event.nativeEvent && event.nativeEvent.isComposing));
                  if (composing || event.shiftKey) return; // Shift+Enter 换行
                  if (event.ctrlKey || event.metaKey || event.altKey) {
                    if (event.ctrlKey || event.metaKey) { event.preventDefault(); void sendAsk(); }
                    return;
                  }
                  event.preventDefault();
                  void sendAsk();
                },
              }),
              h('div', { className: 'stw-row' },
                h('select', {
                  className: 'stw-select', value: askMode, 'aria-label': t('askTitle'), style: { width: 'auto', flex: '0 1 auto', minHeight: '36px' },
                  disabled: readOnly || busy,
                  onChange: (event) => setAskMode(event && event.target && event.target.value === 'steer' ? 'steer' : 'queue'),
                },
                h('option', { value: 'queue' }, t('askQueue')),
                h('option', { value: 'steer' }, t('askSteer'))),
                h('span', { className: 'stw-space' }),
                h('button', {
                  type: 'button', className: 'stw-btn stw-btn-primary',
                  disabled: busy || askText.trim() === '' || readOnly,
                  onClick: () => { void sendAsk(); },
                }, busy ? t('askSending') : t('askSend'))),
              readOnly ? h('div', { className: 'stw-hint' }, t('readOnlyAction')) : null);

            return h('div', { className: 'stw-detail-wrap' },
              h('div', { className: 'stw-detail-head' },
                h('div', { className: 'stw-detail-head-row' },
                  h('button', { type: 'button', className: 'stw-btn stw-back', onClick: backToList }, t('back')),
                  isSteward ? renderAvatar(stewardAvatar, 'sm') : null,
                  h('span', { className: 'stw-section-title', style: { flex: '1 1 120px' } }, String(display)),
                  row && row.status ? statusBadge(row.status) : null,
                  isSteward ? h('span', { className: 'stw-badge', style: { color: 'var(--dsw-alias-brand-primary)' } }, t('stewardBadge')) : null,
                  h('span', { className: 'stw-space' }),
                  h('button', { type: 'button', className: 'stw-btn', disabled: busy || refreshing, onClick: () => { void refresh({ force: true }); } }, t('refresh')))),
              h('div', { className: 'stw-chat-stage' },
                h('div', { className: 'stw-detail-body', ref: chatBodyRef, onScroll: onChatScroll },
                  detailError !== null ? h('div', { className: 'stw-notice stw-notice-error', role: 'alert' },
                    h('div', null, t('detailLoadFail') + String(detailError)),
                    h('div', { className: 'stw-row', style: { marginTop: '6px' } },
                      h('button', { type: 'button', className: 'stw-btn', onClick: retryDetail }, t('retry')))) : null,
                  detailLoading && !detailIsForSelected ? h('div', { className: 'stw-note', role: 'status' }, t('loadingDetail')) : null,
                  renderAttention(),
                  transcriptBlock),
                showToBottom ? h('div', { className: 'stw-to-bottom-slot' },
                  h('button', {
                    type: 'button', className: 'stw-to-bottom',
                    'aria-label': t('toBottom'), title: t('toBottom'),
                    onClick: returnToBottom,
                  }, h('svg', {
                    width: 16, height: 16, viewBox: '0 0 16 16', 'aria-hidden': true, focusable: 'false',
                  }, h('path', {
                    d: 'M3.5 6l4.5 4.5L12.5 6',
                    fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round',
                  })))) : null),
              composer);
          };

          // ───────────── 渲染：弹层 ─────────────

          const renderPendingDialog = () => {
            if (!pendingAction) return null;
            const action = pendingAction;
            const close = () => setPendingAction(null);
            const lines = [];
            let title = t('confirmTitle');
            if (action.kind === 'adopt') {
              lines.push(fmt(action.clear ? t('confirmAdoptClear') : t('confirmAdopt'), { id: action.display || action.sessionId }));
              lines.push(String(action.sessionId));
            } else if (action.kind === 'model') {
              lines.push(fmt(t('confirmModel'), { id: action.display || action.sessionId }));
              lines.push(action.provider + ' / ' + action.model);
              lines.push(action.interrupt?'将打断当前回复再切换':'当前回复结束后切换');
              lines.push(t(action.subagent ? 'modelSubagentWarn' : 'modelGlobalWarn'));
            } else if (action.kind === 'card') {
              title = t('confirmTitle') + ' · ' + t('cardTitle');
              lines.push(fmt(t('confirmCard'), { title: action.title || action.verb }));
              if (action.brief) lines.push(String(action.brief));
              lines.push(t('cardVerbLabel') + '：' + action.verb);
              lines.push(t('confirmCardHint'));
            } else if (action.kind === 'share') {
              title = t('shareOptionsTitle');
              lines.push(t('shareMode') + '：' + (action.mode === 'write' ? t('shareModeWrite') : t('shareModeView')));
              lines.push(t('shareTtl') + '：' + String(action.ttlMinutes) + ' ' + t('minutesUnit'));
              lines.push(t('shareLinkNote'));
            } else if (action.kind === 'shareStop') {
              lines.push(t('confirmShareStop'));
              if (action.link) lines.push(String(action.link));
            } else if (action.kind === 'feishuReset') {
              lines.push(t('feishuResetHint'));
              lines.push(t('feishuReset'));
            } else if (action.kind === 'unwatch') {
              lines.push(fmt(t('confirmUnwatch'), { id: action.display || action.sessionId }));
              if (action.display) lines.push(String(action.sessionId));
            }
            return h('div', { className: 'stw-overlay' },
              h('div', { className: 'stw-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
                h('div', { className: 'stw-dialog-title' }, title),
                lines.map((line, i) => h('div', { key: 'dl-' + i, className: 'stw-note', style: { background: 'transparent', padding: '0', border: '0' } }, line)),
                h('div', { className: 'stw-row' },
                  h('button', { type: 'button', className: 'stw-btn' + ((action.kind === 'shareStop' || action.kind === 'feishuReset') ? ' stw-btn-danger' : ' stw-btn-primary'), disabled: busy, onClick: confirmPending },
                    action.kind === 'shareStop' ? t('stopConfirm') : (action.kind === 'share' ? t('shareConfirm') : (action.kind === 'feishuReset' ? t('feishuReset') : (action.kind === 'card' ? t('cardRun') : t('confirm'))))),
                  h('button', { type: 'button', className: 'stw-btn', disabled: busy, onClick: close }, t('cancel')))));
          };

          const renderShareOptionsDialog = () => {
            if (!shareOptionsOpen) return null;
            const ttlValue = shareDraft.ttl;
            const mode = shareDraft.mode === 'write' ? 'write' : 'view';
            // 0.4.0：分享方式二选一 —— 手机网页链接（Liveshare）/ 推送到飞书机器人
            const channel = shareDraft.channel === 'feishu' ? 'feishu' : 'liveshare';
            const fs = snapshot && snapshot.feishu && typeof snapshot.feishu === 'object' ? snapshot.feishu : null;
            const botConnected = Boolean(fs && fs.state === 'connected');
            const botBound = Boolean(fs && fs.bound);
            const botReady = botConnected && botBound;
            const pickChannel = (next) => setShareDraft((prev) => ({ ...prev, channel: next }));
            return h('div', { className: 'stw-overlay' },
              h('div', { className: 'stw-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('shareOptionsTitle') },
                h('div', { className: 'stw-dialog-title' }, t('shareOptionsTitle')),
                h('div', { className: 'stw-field' },
                  h('div', { className: 'stw-strong' }, t('feishuChannel')),
                  h('label', { className: 'stw-check' },
                    h('input', { type: 'radio', name: 'stw-share-channel', checked: channel === 'liveshare', onChange: () => pickChannel('liveshare') }),
                    h('span', null, t('feishuChannelLink'))),
                  h('label', { className: 'stw-check' },
                    h('input', { type: 'radio', name: 'stw-share-channel', checked: channel === 'feishu', onChange: () => pickChannel('feishu') }),
                    h('span', null, t('feishuChannelBot'))),
                  h('div', { className: 'stw-hint' }, channel === 'feishu' ? t('feishuChannelBotHint') : t('feishuChannelLinkHint'))),
                channel === 'feishu' ? h('div', { className: 'stw-field' },
                  h('div', { className: 'stw-row' },
                    h('span', { className: 'stw-chip' }, botConnected ? t('feishuConnected') : t('feishuStopped')),
                    h('span', { className: 'stw-chip' }, botBound ? t('feishuBound') : t('feishuUnbound'))),
                  !botReady ? h('div', { className: 'stw-hint' }, !fs || !fs.appId || !botConnected ? t('feishuChannelNotReady') : t('feishuChannelNotBound')) : null,
                  botBound && botConnected ? h('div', { className: 'stw-hint' }, '「' + t('feishuPush') + '」将提纲、汇总、会话和日程入口完整推到飞书。直接在卡片中派单、查看总览图、勾选待办及验收，无需网页分享。') : null,
                  h('div', { className: 'stw-row' },
                    h('button', {
                      type: 'button', className: 'stw-btn stw-btn-primary', disabled: busy || !botReady,
                      onClick: () => { setShareOptionsOpen(false); void pushFeishu(''); },
                    }, t('feishuPush')),
                    h('button', {
                      type: 'button', className: 'stw-btn',
                      onClick: () => { setShareOptionsOpen(false); setTab('more'); },
                    }, t('tabMore')))) : null,
                channel === 'liveshare' ? h('div', { className: 'stw-field' },
                  h('div', { className: 'stw-strong' }, t('shareMode')),
                  h('label', { className: 'stw-check' },
                    h('input', { type: 'radio', name: 'stw-share-mode', checked: mode === 'view', onChange: () => setShareDraft((prev) => ({ ...prev, mode: 'view' })) }),
                    h('span', null, t('shareModeView'))),
                  h('label', { className: 'stw-check' },
                    h('input', { type: 'radio', name: 'stw-share-mode', checked: mode === 'write', onChange: () => setShareDraft((prev) => ({ ...prev, mode: 'write' })) }),
                    h('span', null, t('shareModeWrite'))),
                  h('div', { className: 'stw-hint' }, mode === 'write' ? t('shareModeWriteHint') : t('shareModeViewHint'))) : null,
                channel === 'liveshare' ? h('div', { className: 'stw-field' },
                  h('div', { className: 'stw-strong' }, t('shareTtl')),
                  h('select', {
                    className: 'stw-select', value: ttlValue,
                    'aria-label': t('shareTtl'),
                    onChange: (event) => {
                      const value = event && event.target ? String(event.target.value) : '720';
                      setShareFormError(null);
                      setShareDraft((prev) => ({ ...prev, ttl: value }));
                    },
                  },
                  TTL_PRESETS.map((minutes) => h('option', { key: String(minutes), value: String(minutes) }, t('ttl' + minutes))),
                  h('option', { value: 'custom' }, t('ttlCustom')))) : null,
                channel === 'liveshare' && ttlValue === 'custom' ? h('div', { className: 'stw-field' },
                  h('input', {
                    className: 'stw-input', type: 'text', inputMode: 'numeric', value: shareDraft.customTtl,
                    placeholder: t('shareCustomMinutes'), 'aria-label': t('shareCustomMinutes'),
                    onChange: (event) => { setShareFormError(null); setShareDraft((prev) => ({ ...prev, customTtl: event && event.target ? String(event.target.value) : '' })); },
                  })) : null,
                shareFormError !== null ? h('div', { className: 'stw-notice stw-notice-error', role: 'alert' }, String(shareFormError)) : null,
                channel === 'liveshare' ? h('div', { className: 'stw-hint' }, t('shareLinkNote')) : null,
                h('div', { className: 'stw-row' },
                  channel === 'liveshare'
                    ? h('button', { type: 'button', className: 'stw-btn stw-btn-primary', onClick: submitShareOptions }, t('shareConfirm'))
                    : null,
                  h('button', { type: 'button', className: 'stw-btn', onClick: () => setShareOptionsOpen(false) }, t('cancel')))));
          };

          // ───────────── 渲染：主结构 ─────────────

          const noticeView = notice ? h('div', {
            className: 'stw-notice stw-notice-' + (notice.tone || 'info'),
            role: notice.tone === 'error' ? 'alert' : 'status',
          }, String(notice.text)) : null;

          const pickPool = suggestions.length > 0 ? suggestions : suggestPool;
          const shareCapability = snapshot && snapshot.shareCapability && typeof snapshot.shareCapability === 'object' ? snapshot.shareCapability : null;
          const shareUnavailable = Boolean(shareCapability && shareCapability.available === false);
          const shareCapabilityMessage = shareCapability && shareCapability.message ? String(shareCapability.message) : '';

          const [draftJob, setDraftJob] = React.useState('');
          const [whenJob, setWhenJob] = React.useState('');
          const [historyMode, setHistoryMode] = React.useState(false);
          const composer = React.useRef(null);
          const sendPlan = async (input) => {
            if (!localOrchestrationOwner(accessRef.current) || !stewardId) return;
            const result = await run(() => call('plan', input),
              input.action === 'cancel' ? '已取消排班' : input.at ? '已加入排班' : '已提交给总管家', '日程操作失败 · ');
            if (!result.ok) return;
            if (input.action === 'add') { setDraftJob(''); setWhenJob(''); }
            setHistoryMode(input.action !== 'cancel' && !input.at);
            void refresh();
          };
          const [memoDraft, setMemoDraft] = React.useState({todo:'',review:''});
          const [decisionOpen,setDecisionOpen]=React.useState(false);
          const [searchModel,setSearchModel]=React.useState('');
          const [interrupt,setInterrupt]=React.useState(false);
          const [tagName,setTagName]=React.useState('');
          const [suggested,setSuggested]=React.useState([]);
          const [preference,setPreference]=React.useState(null);
          const [decisionWait,setDecisionWait]=React.useState(null);
          const [memoTargets, setMemoTargets] = React.useState({});
          const [editTitle, setEditTitle] = React.useState(null);
          const [rates, setRates] = React.useState(() => {
            try { return JSON.parse(globalThis.localStorage.getItem('stw.rates') || '{}') || {}; }
            catch { return {}; }
          });
          // 0.7.1：对话页新增状态必须追加在所有既有 hooks 之后，避免移动测试依赖的固定槽位。
          const [showToBottom, setShowToBottom] = React.useState(false);
          const showToBottomRef = React.useRef(false);
          showToBottomRef.current = showToBottom;
          const [railPreview, setRailPreview] = React.useState(null);
          // 0.7.1：常用列表/侧栏条目的操作子面板（重命名 / 移出常用）。追加在 hooks 末尾，避免打乱既有槽位。
          const [rowMenu, setRowMenu] = React.useState(null);
          const [modelReply,setModelReply]=React.useState(null);
          const [reportList,setReportList]=React.useState([]);
          const [modelList,setModelList]=React.useState([]);
          const [fallbackKey,setFallbackKey]=React.useState('');
          const listNavigationRef = React.useRef(null);
          React.useEffect(() => () => {
            listNavigationRef.current?.abort();
            listNavigationRef.current = null;
          }, []);
          const localReports=()=>call('supervisor.reports',{action:'list'});
          React.useEffect(()=>{
            let alive=true;
            setReportList([]);
            if(tab!=='chat'||access.mode!=='owner'||!stewardId||selected!==stewardId)return;
            const refreshReports=()=>localReports().then(items=>{if(alive)setReportList(items)}).catch(()=>{if(alive)setReportList([])});
            refreshReports();const timer=setInterval(refreshReports,5000);return()=>{alive=false;clearInterval(timer)};
          },[tab,access.mode,stewardId,selected]);
          const reportAction=(id,action)=>run(async()=>{
            const v=await call('supervisor.reports',{id,action});
            if(action==='download'){const bytes=Uint8Array.from(atob(v.data),x=>x.charCodeAt(0));const u=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));
              const a=document.createElement('a');a.href=u;a.download=v.name;a.click();setTimeout(()=>URL.revokeObjectURL(u),2000)}
            setReportList(await localReports());
          });
          const [exportView,setExportView]=React.useState(null);
          const [maskTerm,setMaskTerm]=React.useState('');
          const [reviewArchive, setReviewArchive] = React.useState(null);
          const [reviewArchiveIds, setReviewArchiveIds] = React.useState([]);
          const [exportNote,setExportNote]=React.useState('');
          const [exportBusy,setExportBusy]=React.useState(false);
          const exportLock=React.useRef(false);
          const [exportScope,setExportScope]=React.useState('');
          const [cruiseQuery,setCruiseQuery] = React.useState('');
          const [cruiseFilter,setCruiseFilter] = React.useState('all');
          const [cruiseView,setCruiseView] = React.useState('status');
          const [planMode,setPlanMode]=React.useState('agenda'), [worklogMounted,setWorklogMounted]=React.useState(false),
            [worklogLink,setWorklogLink]=React.useState(null), [worklogJump,setWorklogJump]=React.useState(null);
          const openWorklog=(link=null)=>{
            setWorklogMounted(true);setPlanMode('worklog');setTab('plan');if(link)setWorklogJump({key:link.key,nonce:worklogOpId()});
          };

          const renderUsage = (usage) => {
            if (!usage?.length) return h('span',{className:'stw-hint'},'暂无用量记录');
            const data = usage.map(row => {
              const pro = /deepseek-(v4-)?pro$/i.test(row.model);
              const prices = rates?.[row.model] || (pro ? [9,27,0.3] : [2,8,0.04]);
              const cache = Math.min(row.input, row.cache || 0);
              const cost = ((row.input-cache)*prices[0]+row.output*prices[1]+cache*prices[2])/1000000;
              return {...row,prices,cost};
            });
            const total = data.reduce((n,x)=>n+x.input+x.output,0);
            const missing = data.reduce((n,x)=>n+x.missing,0);
            const price = data.reduce((n,x)=>n+x.cost,0);
            return h('details',{className:'stw-meter'},
              h('summary',null,'用量 · ' + total.toLocaleString() + ' tokens · 约 ¥' + price.toFixed(4) +
                (missing ? ' · ' + missing + ' 次未上报' : '')),
              h('p',{className:'stw-hint'},'当前会话全部可读记录。未上报的调用不计入估算。单价为元 / 百万 tokens，按模型保存在本机。默认参考 DeepSeek Flash 或 Pro 高峰价，其他模型按 Flash 示例价估算。'),
              data.map(({model,source,input,output,cache,cost,prices,calls}) =>
                h('div',{key:model+source,className:'stw-meter-line'},
                  h('strong',null,source + ' · ' + model + ' · ' + calls + ' 次'),
                  h('div',null,'输入 ' + input.toLocaleString() + ' · 含缓存 ' + cache.toLocaleString() + ' · 输出 ' + output.toLocaleString() + ' · 约 ¥' + cost.toFixed(4)),
                  h('div',{className:'stw-row'},['输入','输出','缓存命中'].map((label,i) =>
                    h('label',{key:label},label+' ',h('input',{className:'stw-input',type:'number',min:0,step:'any',value:prices[i],
                      onChange:e=>{
                        const next = prices.slice();
                        next[i] = e.target.value === '' ? '' : Math.max(0, Number(e.target.value));
                        const updated = {...rates,[model]:next};
                        setRates(updated);
                        try { globalThis.localStorage.setItem('stw.rates',JSON.stringify(updated)); } catch {}
                      }})))))));
          };
          const updateMemo = async input => {
            if (access.readOnly) return;
            const result = await run(()=>call('memo',input), input.action === 'tag' ? '标签已更新' : input.action === 'add' ? '已记录' :
              !input.done ? '已恢复' : input.kind === 'todo' ? '已完成' : '已验收', '备忘更新失败 · ');
            if (result.ok) {
              if (input.action === 'add') setMemoDraft(prev=>({...prev,[input.kind]:''}));
              await refresh({force:true,silent:true});
            }
          };
          const loadReviewArchive = async () => {
            if (access.readOnly || access.mode!=='owner' || !stewardId) return;
            const result=await run(()=>call('memo',{action:'archive.preview'}),'旧汇总记录已预览','读取归档预览失败 · ');
            if(result.ok) {setReviewArchive(result.value);setReviewArchiveIds([]);}
          };
          const changeReviewArchive = async (ids, restore=false) => {
            if (access.readOnly || access.mode!=='owner' || !ids.length || reviewArchive?.owner!==stewardId) return;
            const result=await run(()=>call('memo',{action:restore?'archive.restore':'archive',ids,owner:stewardId}),
              restore?'已恢复到待验收':'已归档（未标记为验收）','归档操作失败 · ');
            if(result.ok) {setReviewArchive(result.value);setReviewArchiveIds([]);await refresh({force:true,silent:true});}
          };
          const renderReviewArchive = disabled => {
            const preview=reviewArchive?.owner===stewardId?reviewArchive:null;
            const selected=preview?.candidates.filter(m=>reviewArchiveIds.includes(m.id)).map(m=>m.id)||[];
            return h('details',{className:'stw-memo-archive'},
              h('summary',null,'清理旧汇总待验收（可恢复）'),
              h('p',{className:'stw-hint'},'旧版汇总记录未区分巡查和实际交付，需人工选择。归档不代表验收，不影响手工记录。'),
              h('button',{className:'stw-btn',disabled,onClick:loadReviewArchive},preview?'刷新预览':'预览待清理记录'),
              preview ? h('div',null,
                h('p',null,'待确认旧记录 · '+preview.candidates.length+'（已选 '+selected.length+'）'),
                h('div',{className:'stw-memo-list'},preview.candidates.map(m=>h('label',{key:m.id,className:'stw-memo-line'},
                  h('input',{type:'checkbox',disabled,checked:selected.includes(m.id),'aria-label':'选择归档 '+m.text,
                    onChange:e=>setReviewArchiveIds(prev=>e.target.checked?[...prev,m.id]:prev.filter(id=>id!==m.id))}),
                  h('span',null,h('small',{className:'stw-hint'},m.project || m.sessionId || '未分配会话'),h('div',null,m.text))))),
                h('button',{className:'stw-btn',disabled:disabled||!selected.length||selected.length>500,onClick:()=>changeReviewArchive(selected)},'归档所选 '+selected.length+' 条'),
                h('details',null,h('summary',null,'已归档 · '+preview.archived.length),
                  h('div',{className:'stw-memo-list'},preview.archived.map(m=>h('div',{key:m.id,className:'stw-memo-line'},
                    h('span',{className:'stw-space'},h('small',{className:'stw-hint'},m.project || m.sessionId || '未分配会话'),h('div',null,m.text)),
                    h('button',{className:'stw-btn',disabled,onClick:()=>changeReviewArchive([m.id],true)},'恢复')))))) : null);
          };
          const renderMemos = () => h('div',{className:'stw-memos'}, ['todo','review'].map(kind=>{
            const review = kind === 'review';
            const title = review ? '待验收' : '待办';
            const items = (snapshot?.memos || []).filter(item=>item.kind===kind);
            const open = items.filter(m=>!m.doneAt);
            const closed = items.filter(m=>m.doneAt).sort((a,b)=>b.doneAt-a.doneAt);
            const disabled = busy || access.readOnly || !stewardId;
            const projects = rows.filter(r=>r.sessionId!==stewardId);
            const target = projects.find(r=>r.sessionId===memoTargets[kind]);
            const memoTag=tags.find(tag=>'tag:'+tag===memoTargets[kind]);
            const sessions = list => {
              const bySession = new Map();
              for (const m of list) {
                const id = m.sessionId || '';
                if (!bySession.has(id)) bySession.set(id,[]);
                bySession.get(id).push(m);
              }
              return Array.from(bySession, ([id,group])=>{
                const name = projects.find(r=>r.sessionId===id)?.display || group[0].project || '未分配会话';
                return h('details',{key:id||'unassigned',className:'stw-memo-group',open:group.length <= 5},
                  h('summary',null,name+' · '+group.length),group.map(line));
              });
            };
            const groups = list => renderGrouped(list, sessions);
            const line = m => m.dynamic ? h('button',{key:m.id,className:'stw-btn',onClick:()=>{
              if(inbox.some(q=>q.sessionId===m.sessionId && q.callId===m.callId)) setDecisionOpen(true);
              else selectSession(m.sessionId);
            }},'待拍板 · '+m.text) : h('label',{key:m.id,className:'stw-memo-line'},
              h('input',{type:'checkbox',checked:Boolean(m.doneAt),disabled,
                'aria-label':(m.doneAt?'恢复':review?'验收':'完成')+' '+m.text,
                onChange:()=>updateMemo({action:'check',id:m.id,kind,done:!m.doneAt})}),
              h('span',null,h('small',{className:'stw-hint'},[m.source,m.doneAt?new Date(m.doneAt).toLocaleString():null].filter(Boolean).join(' · ')),
                h(m.doneAt?'s':'div',null,m.text),
                tags.length && !access.readOnly ? h('select',{className:'stw-select',value:m.ownTag||'','aria-label':'事项标签 · '+m.text,
                  disabled,onClick:e=>e.stopPropagation(),onChange:e=>updateMemo({action:'tag',id:m.id,tag:e.target.value})},
                  h('option',{value:''},m.sessionId?'跟随会话标签':'未分组'),tags.map(tag=>h('option',{key:tag,value:tag},tag))) : null));
            return h('section',{key:kind,className:'stw-memo-box','aria-label':title},
              h('div',{className:'stw-row'},h('strong',null,title),h('span',{className:'stw-chip'},String(open.length)),
                h('span',{className:'stw-space'}),h('small',{className:'stw-hint'},review?'勾选即验收':'勾选即完成')),
              !access.readOnly ? h('form',{className:'stw-memo-editor',onSubmit:e=>{
                e.preventDefault();
                if (!disabled && memoDraft[kind].trim()) void updateMemo({action:'add',kind,text:memoDraft[kind],tag:memoTag,sessionId:target?.sessionId,project:target?.display});
              }},
                h('select',{className:'stw-input','aria-label':title+'所属会话',value:target?.sessionId || (memoTag?'tag:'+memoTag:''),disabled,
                  onChange:e=>setMemoTargets({...memoTargets,[kind]:e.target.value})},
                  h('option',{value:''},'未分配会话'),tags.map(tag=>h('option',{key:tag,value:'tag:'+tag},'标签 · '+tag)),projects.map(r=>h('option',{key:r.sessionId,value:r.sessionId},r.display || r.title || r.sessionId))),
                h('input',{className:'stw-input',maxLength:1600,disabled,value:memoDraft[kind],
                placeholder:review?'交付物和验收标准':'记录下一件要做的事','aria-label':'添加'+title,
                onChange:e=>setMemoDraft({...memoDraft,[kind]:e.target.value})}),
                h('button',{type:'submit',className:'stw-btn',disabled:disabled||!memoDraft[kind].trim()},'添加')) : null,
              h('div',{className:'stw-memo-list'},open.length?groups(open):h('div',{className:'stw-hint'},'暂无'+title+'事项')),
              closed.length ? h('details',null,h('summary',null,(review?'已验收':'已完成')+' · '+closed.length),h('div',{className:'stw-memo-list'},groups(closed))) : null,
              review && !access.readOnly && access.mode==='owner' ? renderReviewArchive(disabled) : null);
          }));
          const renderPlan = () => {
            const jobs = snapshot && Array.isArray(snapshot.jobs) ? snapshot.jobs : [];
            const planned = jobs.filter(j => j.status === 'planned');
            const history = jobs.filter(j => j.status !== 'planned').sort((a,b) => (b.end || b.sent || b.at) - (a.end || a.sent || a.at));
            const list = historyMode ? history : planned;
            const canManagePlan=localOrchestrationOwner(access);
            const disabled = busy || !canManagePlan || !stewardId;
            const stamp = ms => new Date(ms).toLocaleString('zh-CN', { year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false });
            const button = (label, click, primary, off) => canManagePlan ? h('button', {
              type:'button', className:'stw-btn' + (primary ? ' stw-btn-primary' : ''), disabled:disabled || Boolean(off), onClick:click,
            }, label) : null;
            return h('div', {className:'stw-plan-inner'},
              h('div', {className:'stw-plan-compose'},
                h('div',{className:'stw-row'},
                  h('strong', {className:'stw-title'}, '管家日程'),
                  h('span',{className:'stw-space'}),
                  h('button',{type:'button',className:'stw-btn',disabled:busy || access.readOnly,onClick:()=>pushFeishu('')},'发送面板到飞书')),
                h('textarea',{className:'stw-textarea',ref:composer,rows:3,maxLength:2000,disabled,value:draftJob,
                  'aria-label':'工作指令',placeholder:stewardId ? '交给管家做什么？写下任务、交付物和验收条件…' : '请先指定总管家',
                  onChange:e=>setDraftJob(e.target.value)}),
                h('div',{className:'stw-row'},
                  h('input',{type:'datetime-local',className:'stw-input',disabled,value:whenJob,'aria-label':'执行时间',onChange:e=>setWhenJob(e.target.value)}),
                  whenJob ? button('清除时间',()=>setWhenJob('')) : null,
                  button(whenJob ? '加入排班' : '立即执行',()=>sendPlan({action:'add',text:draftJob,at:whenJob ? Date.parse(whenJob) : null}),true,!draftJob.trim() || (whenJob && !(Date.parse(whenJob)>Date.now())))),
                h('div',{className:'stw-hint'},!canManagePlan ? '排班只可由本机所有者管理。' : whenJob && !(Date.parse(whenJob)>Date.now()) ? '请选择未来时间' :
                  '按设备当地时间预约 · 宿主离线时将在恢复后补发。' + (autoFor('timeline') ? '每轮结束后自动整理时间线。' : '时间线仅保留回复摘录。'))),
              renderMemos(),
              jobs.some(j=>j.patrolStatus && j.patrolStatus!=='recovered') ? h('section',{className:'stw-settings-section'},
                h('strong',null,'巡查待处理 · '+jobs.filter(j=>j.patrolStatus && j.patrolStatus!=='recovered').length),
                jobs.filter(j=>j.patrolStatus && j.patrolStatus!=='recovered').map(j=>h('article',{className:'stw-job',key:j.id,'data-status':j.status},
                  h('strong',null,j.text),h('div',{className:'stw-job-note'},j.note)))) : null,
              h('div',{className:'stw-plan-mode'},[false,true].map(mode=>h('button',{key:String(mode),type:'button',className:'stw-btn','aria-pressed':historyMode===mode,onClick:()=>setHistoryMode(mode)},
                mode ? '时间线 · '+ history.length : '排班表 · '+planned.length))),
              !list.length ? h('div',{className:'stw-hint'},historyMode ? '暂无记录。管家收到指令后，进度会显示在这里。' : '暂无排班。选择时间，就能预约下一项工作。') :
              h('div',null,renderGrouped(list,group=>group.map(j=>h('article',{key:j.id,className:'stw-job','data-status':j.status},
                h('div',{className:'stw-job-body'},
                  h('div',{className:'stw-row'},h('time',null,stamp(j.start || j.sent || j.at) + (j.end ? ' → '+stamp(j.end) : '')),
                    h('span',{className:'stw-job-state'},j.label)),
                  j.tag?h('span',{className:'stw-chip'},j.tag):null,h('strong',null,j.text),
                  j.note ? h('div',{className:'stw-job-note'},j.note) : null,
                  h('div',{className:'stw-row'},historyMode ?
                    button('基于此任务派单',()=>{ setDraftJob(j.text); setWhenJob(''); composer.current?.focus(); },false,Boolean(draftJob.trim())) :
                    button('现在执行',()=>sendPlan({action:'run',id:j.id}),true),
                    historyMode ? null : button('取消排班',()=>sendPlan({action:'cancel',id:j.id})))))))));
          };

          // 日程与对话共享快照。
          // 「更多」「设置」固定在右侧；面板都渲染进树，非当前标签用 hidden 隐藏。
          const TAB_IDS = ['summary', 'list', 'chat', 'plan', 'more', 'settings'];
          const activeTab = TAB_IDS.indexOf(tab) !== -1 ? tab : 'summary';
          const leftTabs = [
            { id: 'summary', label: t('tabSummary') },
            { id: 'list', label: t('tabList'), count: rows.length },
            { id: 'chat', label: t('tabChat') },
            { id: 'plan', label: '日程' },
          ];
          const rightTabs = [
            { id: 'more', label: t('tabMore') },
            { id: 'settings', label: t('tabSettings') },
          ];
          const renderTabButton = (item) => h('button', {
              key: item.id, type: 'button', role: 'tab', id: 'stw-tab-' + item.id,
              className: 'stw-tab' + (activeTab === item.id ? ' stw-tab-active' : ''),
              'aria-selected': activeTab === item.id ? 'true' : 'false',
              'aria-controls': 'stw-tabpanel-' + item.id,
              onClick: () => {
                setTab(item.id);
                // 0.3.8：切到对话页看管家时熄灭未读红点，并强制定位到底部
                if (item.id === 'chat') {
                  chatForceRef.current = true;
                  chatStickRef.current = true;
                  if (selected === stewardId) markStewardSeen();
                }
              },
            },
            h('span', null, item.label),
            item.id === 'list' && item.count > 0 ? h('span', { className: 'stw-tab-count' }, String(item.count)) : null);
          const renderTabBar = () => h('div', { className: 'stw-tabs', role: 'tablist', 'aria-label': t('tabLabel') },
            h('span', { className: 'stw-tabs-left' }, leftTabs.map(renderTabButton)),
            h('span', { className: 'stw-space' }),
            h('span', { className: 'stw-tabs-right' }, rightTabs.map(renderTabButton)));

          const tabPanel = (id, className, content) => h('div', {
            className: 'stw-tabpanel' + (className ? ' ' + className : ''),
            id: 'stw-tabpanel-' + id,
            role: 'tabpanel',
            'aria-labelledby': 'stw-tab-' + id,
            hidden: activeTab !== id ? true : undefined,
            'data-tab': id,
          }, content);

          const renderOverview = () => h('div', { className: 'stw-main', style: { display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px 12px', overflowY: 'auto' } },
            h('div', { className: 'stw-row' },
              h('span', { className: 'stw-section-title' }, t('overviewPage')),
              access.readOnly ? null : h('button',{type:'button',className:'stw-btn stw-btn-primary',disabled:busy,onClick:()=>feishuRun(()=>call('feishu.overview',{}),'总览已发送到飞书',t('feishuPushFail'))},'发送总览到飞书'),
              h('span', { className: 'stw-space' }),
              h('button', { type: 'button', className: 'stw-btn', onClick: () => setOverviewHtml(null) }, t('close'))),
            h('iframe', { title: t('overviewPage'), srcDoc: overviewHtml, style: { width: '100%', flex: '1 1 auto', minHeight: '420px', border: '1px solid var(--stw-border)', borderRadius: '12px', background: 'transparent' } }));

          // 0.3.5：「更多」从顶栏折叠区改成独立标签页，不占对话页
          const renderMorePage = () => {
            const lastOverview = lastOverviewRecord();
            const lastOverviewPath = lastOverview && typeof lastOverview.path === 'string' ? lastOverview.path : '';
            const fallbackBlock = access.mode==='owner'?cruiseCard('fallback',
              h('strong',null,'总管家模型兜底'),
              h('p',null,'当前兜底：'+(snapshot?.settings?.supervisorFallback?.sessionId===stewardId && snapshot?.settings?.supervisorFallback?.model?snapshot.settings.supervisorFallback.provider+'/'+snapshot.settings.supervisorFallback.model:'关闭')+'。仅在宿主重试耗尽后切换；不改变宿主全局默认。'),
              h('button',{type:'button',disabled:busy||!stewardId,onClick:()=>run(async()=>{const m=await call('supervisor.models',{});setModelList(m.choices);setFallbackKey(m.fallback?m.fallback.provider+'/'+m.fallback.model:'')})},'读取已配置模型'),
              modelList.length?h('select',{value:fallbackKey,onChange:e=>setFallbackKey(e.target.value),'aria-label':'兜底模型'},h('option',{value:''},'关闭兜底'),modelList.map(m=>h('option',{key:JSON.stringify(m),value:m.provider+'/'+m.model},m.provider+'/'+m.model))):null,
              modelList.length?h('button',{type:'button',disabled:busy,onClick:()=>run(async()=>{await call('supervisor.fallback',{key:fallbackKey});await refresh({force:true,silent:true})},'兜底设置已保存')},'保存兜底'):null):null;
            const diagnosticsBlock = access.mode==='owner'?cruiseCard('diagnostics',
              h('strong',null,t('railDiagnostics')),
              h('label',null,'诊断范围 ',h('select',{value:exportScope,disabled:exportBusy,'aria-label':'诊断范围',onChange:e=>setExportScope(e.target.value)},
                h('option',{value:''},'全部常用会话'),[...new Set([stewardId,...rows.map(r=>r.sessionId)].filter(Boolean))].map(id=>h('option',{key:id,value:id},rows.find(r=>r.sessionId===id)?.display||id)))),
              h('button',{type:'button',className:'stw-btn',disabled:exportBusy,onClick:exportRecords},'导出日志和交互记录'),
              exportNote?h('p',{role:'status'},exportNote):null,
              h('small',null,'先在本机脱敏，再预览、审查和下载。请勿未经核对直接分享。'),
              exportView?h('div',{className:'stw-section'},
                h('strong',null,'导出预览（本机脱敏后）'),
                h('p',{role:'status'},({local:'尚未进行 AI 审查',reviewed:'AI 已核查字段特征，不代表无敏感信息',partial:'仅核查前 200 个字段，其余未审查',unavailable:'AI 未完成审查；仅本机规则已生效'})[exportView.status]),
                exportView.pages?h('div',null,h('button',{type:'button',disabled:exportBusy||exportView.page===0,onClick:()=>changeExport('page',{page:exportView.page-1})},'上一页'),
                  ' 第 '+(exportView.page+1)+' / '+exportView.pages+' 页 · 共 '+exportView.characters+' 字符 ',
                  h('button',{type:'button',disabled:exportBusy||exportView.page+1>=exportView.pages,onClick:()=>changeExport('page',{page:exportView.page+1})},'下一页')):null,
                h('textarea',{value:exportView.pages?exportView.chunk:exportView.json,readOnly:true,rows:12,'aria-label':exportView.pages?'脱敏后的分页 JSON':'脱敏后的完整 JSON'}),
                h('p',null,'AI 只看字段类型、长度档和预定义词标记，不发送原文。'),
                h('button',{type:'button',disabled:exportBusy,onClick:()=>changeExport('review')},'AI 审查预览'),
                ...(exportView.suggest||[]).map(x=>h('button',{key:x.id,type:'button',disabled:exportBusy,onClick:()=>changeExport('mask',{ids:[x.id]})},'遮盖 '+x.path.join(' / '))),
                h('input',{value:maskTerm,placeholder:'输入需追加遮盖的文本',onChange:e=>setMaskTerm(e.target.value)}),
                h('button',{type:'button',disabled:exportBusy||!maskTerm.trim(),onClick:()=>changeExport('literal',{term:maskTerm})},'遮盖所有匹配文本'),
                h('button',{type:'button',disabled:exportBusy||(exportView.suggest||[]).length>0,onClick:downloadExport},'下载此预览 JSON'),
                h('button',{type:'button',disabled:exportBusy,onClick:()=>{setExportView(null);setMaskTerm('')}},'取消导出')):null):null;
            const overviewBlock = cruiseCard('overview',
              h('button', { type: 'button', className: 'stw-btn', disabled: busy || overviewBusy, onClick: () => { void exportOverviewImage(); } }, t('exportImage')),
              h('div', { className: 'stw-section-title' }, t('overviewLastAt')),
              lastOverviewPath !== ''
                ? h('div', null,
                    h('div', { className: 'stw-overview-result' },
                      h('span', { className: 'stw-overview-path' }, lastOverviewPath + (lastOverview && lastOverview.format ? '（' + String(lastOverview.format).toUpperCase() + '）' : '')),
                      h('button', {
                        type: 'button', className: 'stw-btn stw-btn-primary',
                        disabled: busy || access.readOnly,
                        onClick: () => { void openOverviewArtifact('open'); },
                      }, t('overviewOpenFile')),
                      h('button', {
                        type: 'button', className: 'stw-btn',
                        disabled: busy || access.readOnly,
                        onClick: () => { void openOverviewArtifact('reveal'); },
                      }, t('overviewOpenFolder'))))
                : h('div', { className: 'stw-hint' }, t('overviewNoneYet')));
            const addBlock = cruiseCard('manual-add',
              h('div', { className: 'stw-section-title' }, t('manualAddTitle')),
              h('div', { className: 'stw-row' },
                h('input', {
                  className: 'stw-input', type: 'text', style: { flex: '1 1 140px', width: 'auto' },
                  list: 'stw-session-options', value: addId, placeholder: t('manualPlaceholder'), 'aria-label': t('manualAddTitle'), disabled: access.readOnly,
                  onChange: (event) => setAddId(event && event.target ? String(event.target.value) : ''),
                  onKeyDown: (event) => { if (event && event.key === 'Enter') { const raw = addId; void addWatch(raw, () => setAddId('')); } },
                }),
                h('button', { type: 'button', className: 'stw-btn', disabled: busy || addId.trim() === '' || access.readOnly, onClick: () => { const raw = addId; void addWatch(raw, () => setAddId('')); } }, t('addSession'))),
              h('datalist', { id: 'stw-session-options' },
                (snapshot && Array.isArray(snapshot.suggestPool) ? snapshot.suggestPool : []).map((item) => h('option', { key: item.sessionId, value: item.sessionId }, String(item.title || item.sessionId)))));
            return h('div', { className:'stw-more-page stw-cruise-page' },
              cruiseHeader('03', t('morePageTitle'), t('railMoreSub')),
              cruiseGroup('maintenance',t('railMaintenance'),diagnosticsBlock,fallbackBlock,overviewBlock),
              cruiseGroup('connections',t('railConnections'),
                snapshot === null ? h('div', { className:'stw-note',role:'status' },t('loading')) : renderShares(),
                snapshot === null ? null : renderFeishu()),
              cruiseGroup('watch',t('railSessions'),addBlock,snapshot === null ? null : renderSuggestions()));
          };

          const tags=Array.from(new Set(['管家助手',...(snapshot?.settings?.tags||[])]));
          const writeTags=async input=>{
            if(access.readOnly) return;
            const result=await run(()=>call('tags',input),input.action==='suggest'?'建议已生成，请勾选后应用':'分组已更新');
            if(!result.ok) return;
            if(input.action==='suggest') setSuggested(result.value);
            else {
              applySnapshot(result.value);
              if(input.action==='create') setTagName('');
              if(input.action==='assign') setSuggested([]);
            }
          };
          const renderGrouped=(items,render,drop=false)=>{
            const names=Array.from(new Set([...items.map(m=>m.tag).filter(Boolean),...(drop?tags:[])]));
            if(!names.length) return render(items);
            return [...names,''].map(name=>{
              const group=items.filter(m=>(m.tag||'')===name);
              if(!group.length && (!drop || !name)) return null;
              return h('details',{key:name,className:'stw-tag-section',open:true,
                onDragOver:e=>{if(drop&&!access.readOnly)e.preventDefault();},
                onDrop:e=>{
                  if(!drop||access.readOnly)return;
                  e.preventDefault();
                  const id=e.dataTransfer.getData('application/x-steward-session');
                  if(id) void writeTags({action:'assign',changes:[{sessionId:id,tag:name}]});
                }},
                h('summary',null,(name||'未分组')+' · '+group.length),
                drop&&name&&name!=='管家助手'&&!access.readOnly?h('button',{type:'button',className:'stw-btn',disabled:busy,onClick:()=>writeTags({action:'delete',name})},'移除标签，保留会话'):null,
                render(group));
            });
          };
          // 0.7.1：常用列表专用分组。总管家与管家助手固定在最顶的置顶分组，
          // 其余置顶会话排在活跃排序之前；置顶会话不再落进「未分组」。
          const renderRowGroups = (items, render, drop = false) => {
            const isAssistant = row => Boolean(stewardId && row.sessionId === stewardId) || row.tag === '管家助手';
            const stewardGroup = items.filter(isAssistant);
            const pinnedRest = items.filter(row => !isAssistant(row) && row.pinned === true);
            const rest = items.filter(row => !isAssistant(row) && row.pinned !== true);
            const groupCard = (key, title, group, options = {}) => {
              if (!group.length && !options.keepEmpty) return null;
              const canDrop = drop && !access.readOnly && options.dropTag !== undefined;
              return h('details', { key, className: 'stw-tag-section' + (options.pinned ? ' stw-tag-section-pinned' : ''), open: true,
                onDragOver: e => { if (canDrop) e.preventDefault(); },
                onDrop: e => {
                  if (!canDrop) return;
                  e.preventDefault();
                  const id = e.dataTransfer.getData('application/x-steward-session');
                  if (id && id !== stewardId) void writeTags({ action: 'assign', changes: [{ sessionId: id, tag: options.dropTag }] });
                } },
                h('summary', null, title + ' · ' + group.length),
                drop && options.dropTag && options.dropTag !== '管家助手' && !access.readOnly
                  ? h('button', { type: 'button', className: 'stw-btn', disabled: busy,
                      onClick: () => writeTags({ action: 'delete', name: options.dropTag }) }, '移除标签，保留会话')
                  : null,
                render(group));
            };
            const names = Array.from(new Set([
              ...(drop ? tags.filter(tag => tag !== '管家助手') : []),
              ...rest.map(m => m.tag).filter(tag => tag && tag !== '管家助手'),
            ]));
            const ordinary = names.map(name => groupCard('tag-' + name, name, rest.filter(m => (m.tag || '') === name), { dropTag: name, keepEmpty: drop }));
            const ungrouped = rest.filter(m => !m.tag);
            if (ungrouped.length) ordinary.push(groupCard('tag-', '未分组', ungrouped, { dropTag: '' }));
            return [
              groupCard('steward-assistants', '总管家及助手', stewardGroup, { pinned: true, dropTag: '管家助手', keepEmpty: Boolean(drop) }),
              pinnedRest.length ? groupCard('pinned', '置顶', pinnedRest, { pinned: true }) : null,
              ...ordinary,
            ];
          };
          const tagEditor=()=>access.readOnly?null:h('section',{className:'stw-section'},
            h('form',{className:'stw-row',onSubmit:e=>{e.preventDefault();void writeTags({action:'create',name:tagName});}},
              h('input',{className:'stw-input',value:tagName,maxLength:32,placeholder:'新标签名称',onChange:e=>setTagName(e.target.value)}),
              h('button',{type:'submit',className:'stw-btn',disabled:busy||!tagName.trim()},'新建标签'),
              h('button',{type:'button',className:'stw-btn',disabled:busy,onClick:()=>writeTags({action:'suggest'})},'AI 建议分组')),
            h('small',{className:'stw-hint'},'管家助手可接收耗时任务。拖动会话到标签，或下拉选择。AI 将使用汇总模型读取名称和最近两轮摘录，勾选后才应用。'),
            suggested.map((s,i)=>{
              const row=rows.find(r=>r.sessionId===s.sessionId);
              const edit=patch=>setSuggested(prev=>prev.map((x,j)=>j===i?{...x,...patch}:x));
              return h('div',{key:s.sessionId,className:'stw-row'},
                h('label',null,h('input',{type:'checkbox',checked:Boolean(s.checked),onChange:e=>edit({checked:e.target.checked})}),row?.display+' · '+(row?.tag||'未分组')+' → '),
                h('input',{className:'stw-input',value:s.tag,maxLength:32,onChange:e=>edit({tag:e.target.value})}),
                h('small',null,s.reason));
            }),
            suggested.length?h('div',{className:'stw-row'},
              h('button',{className:'stw-btn stw-btn-primary',disabled:busy||!suggested.some(s=>s.checked),onClick:()=>writeTags({action:'assign',changes:suggested.filter(s=>s.checked)})},'应用勾选项'),
              h('button',{className:'stw-btn',onClick:()=>setSuggested([])},'放弃建议')):null);
          const inbox=snapshot?.inbox||[];
          const decisionCount=inbox.length+(snapshot?.requests?.length||0);
          const reviewDecisions=()=>!decisionOpen?null:h('div',{className:'stw-overlay'},
            h('div',{className:'stw-dialog',role:'dialog','aria-modal':true,'aria-label':'管家决策',style:{width:'min(720px,100%)'}},
              h('div',{className:'stw-row'},h('strong',null,'管家决策 · 待答 '+inbox.length),
                h('span',{className:'stw-space'}),h('button',{className:'stw-btn',onClick:()=>setDecisionOpen(false)},'关闭')),
              (snapshot?.requests||[]).map(p=>h('div',{key:p.id,className:'stw-section'},
                h('strong',null,'确认新建会话 · '+p.title),h('code',null,p.cwd),
                h('p',null,p.assistant?'加入管家助手':'加入常用会话'),
                [true,false].map(accept=>h('button',{key:String(accept),className:'stw-btn',disabled:busy||access.mode!=='owner',onClick:()=>run(async()=>{
                  await call('session.confirm',{id:p.id,accept});await refresh({force:true});
                },accept?'已创建':'已拒绝')},accept?'确认创建':'拒绝')))),
              inbox.map((q,i)=>h('details',{key:q.key,open:i===0,className:'stw-tag-section'},
                h('summary',null,(i+1)+' · '+q.name+' · '+q.text),
                h('small',null,'提问时间 '+new Date(q.at).toLocaleString()+(snapshot.settings?.autoDecision&&!q.deferred&&!q.pending?' · 最早代答 '+new Date(q.at+(snapshot.settings.decisionWaitMinutes||60)*60000).toLocaleString():'')),
                h('p',null,q.context||'暂无更多背景'),q.error?h('p',null,q.error):null,
                q.pending?h('p',null,'已暂存回答，等待宿主接收'):renderQuestion(q,i))),
              h('strong',null,'自动拍板'),
              h('small',null,'每题独立计时。仅识别为可逆本地偏好且可取得干净 Git 回滚点时自动提交；审批、外部操作、高风险及不明确事项仍须本人确认。'),
              h('label',{className:'stw-row'},'等待时间（分钟）',h('input',{type:'number',className:'stw-input',min:1,max:10080,step:1,disabled:access.readOnly,value:decisionWait??snapshot?.settings?.decisionWaitMinutes??60,onChange:e=>setDecisionWait(e.target.value)})),
              h('textarea',{className:'stw-textarea',placeholder:'填写你的决策偏好和不可代答的事项',maxLength:2000,disabled:access.readOnly,
                value:preference??snapshot?.settings?.decisionPreferences??'',onChange:e=>setPreference(e.target.value)}),
              h('div',{className:'stw-row'},[true,false].map(enabled=>h('button',{key:String(enabled),className:'stw-btn'+(enabled===Boolean(snapshot?.settings?.autoDecision)?' stw-btn-primary':''),disabled:busy||access.readOnly,
                onClick:()=>run(async()=>applySnapshot(await call('settings.decision',{enabled,waitMinutes:Number(decisionWait??snapshot?.settings?.decisionWaitMinutes??60),preferences:preference??snapshot?.settings?.decisionPreferences??''})),enabled?'自动拍板已开启':'自动拍板已关闭')},
                (enabled?'开启':'关闭')+'并保存'+(enabled===Boolean(snapshot?.settings?.autoDecision)?'（当前）':'')))),
              h('strong',null,'决策记录'),
              (snapshot?.decisions||[]).map(d=>h('details',{key:d.sessionId+d.callId+d.at+d.status,className:'stw-tag-section'},
                h('summary',null,d.source+' · '+d.name+' · '+new Date(d.at).toLocaleString()),
                h('p',null,d.question),h('p',null,d.context),
                h('p',null,d.answers.map(a=>[...a.selected,a.custom].filter(Boolean).join('、')).join(' / ')),
                d.autoAttempt?h('div',null,h('p',null,'代答依据：'+d.autoAttempt.evidence+' · 等待 '+d.autoAttempt.waitMinutes+' 分钟'),h('p',null,d.autoAttempt.impact),h('p',null,'回滚基线（拍板前干净提交）：'),h('code',null,d.autoAttempt.rollback?.repository+' @ '+d.autoAttempt.rollback?.commit),h('small',null,'如需撤销，仅核对并 revert 本次决策产生的后续提交，切勿重置或丢弃无关修改。')):null,
                h('small',null,({answered:'已提交',stale:'已关闭',queued:'已排队',deferred:'待本人确认'}[d.status]||d.status)+' · '+d.reason)))));
          const exportAction=async(label,fn)=>{
            if(exportLock.current)return;
            exportLock.current=true;setExportBusy(true);setExportNote(label);
            try{await fn();}
            catch(e){if(aliveRef.current)setExportNote(errorMessage(e));}
            finally{exportLock.current=false;if(aliveRef.current)setExportBusy(false);}
          };
          const exportRecords=()=>exportAction('正在读取会话记录…',async()=>{
            const token=globalThis.crypto?.randomUUID?.()||('progress-'+Date.now()+'-'+Math.random());
            let done=false,polling=false;
            const timer=setInterval(async()=>{
              if(done||polling||!aliveRef.current)return;polling=true;
              try{const p=await timedRead('diagnostics',{action:'status',token},2000);
                if(!done&&aliveRef.current&&p.stage!=='idle')setExportNote(p.stage==='scrub'?'正在本机脱敏…':'正在收集会话 '+p.done+' / '+p.total);
              }catch{}finally{polling=false;}
            },750);
            try{const v=await timedRead('diagnostics',{action:'preview',token,paged:true,...(exportScope?{sessionId:exportScope}:{})},100000);
              if(aliveRef.current){setExportView(v);setMaskTerm('');setExportNote('脱敏预览已就绪');}}
            finally{done=true;clearInterval(timer);}
          });
          const changeExport=(action,extra={})=>exportAction(action==='review'?'正在审查字段特征…':'正在读取脱敏预览…',async()=>{
            const result=await timedRead('diagnostics',{action,id:exportView.id,paged:true,...extra},115000);
            if(aliveRef.current){
              setExportView(action==='mask'||action==='literal'?result:{...exportView,...result});
              setMaskTerm('');setExportNote('');
            }
          });
          const downloadExport=()=>exportAction('正在下载已预览的文件…',async()=>{
            let blob;
            if(typeof exportView.json==='string')blob=new Blob([exportView.json],{type:'application/json'});
            else{
              const res=await fetch(API,{method:'POST',headers:{'content-type':'application/json'},
                body:JSON.stringify({op:'diagnostics',body:{action:'download',id:exportView.id}}),signal:AbortSignal.timeout(30000)});
              if(!res.ok||!res.headers.get('content-disposition')?.startsWith('attachment;'))throw Error('预览过期或下载失败，请重新预览');
              blob=await res.blob();
            }
            const url=URL.createObjectURL(blob);
            const a=document.createElement('a');a.href=url;a.download='steward-'+Date.now()+'.json';a.click();
            setTimeout(()=>URL.revokeObjectURL(url),30000);if(aliveRef.current)setExportNote('已下载此脱敏预览');
          });
          const renderCruiseList = () => {
            const groups=[['action','railAction'],['working','railWorking'],['quiet','railQuiet'],['unknown','railUnknown']];
            const matches=rows.filter(row=>cruiseMatches(row,cruiseQuery));
            const shown=matches.filter(row=>cruiseFilter==='all'||cruiseBuckets(row)===cruiseFilter);
            const filtering=Boolean(cruiseQuery.trim()||cruiseFilter!=='all');
            const editor=tagEditor();
            return h('div',{className:'stw-list stw-cruise-page'},
              cruiseHeader('01',t('railList'),t('railListSub')),
              h('div',{className:'stw-cruise-toolbar'},
                h('input',{className:'stw-input',type:'search',value:cruiseQuery,placeholder:t('railSearch'),'aria-label':t('railSearch'),onChange:e=>setCruiseQuery(e.target.value)}),
                h('div',{className:'stw-row',role:'group','aria-label':t('railFilterLabel')},
                  [['all','railAll'],...groups].map(([key,label])=>h('button',{type:'button',key,className:'stw-btn stw-cruise-filter','aria-pressed':cruiseFilter===key,
                    onClick:()=>setCruiseFilter(key)},t(label)+' · '+(key==='all'?matches.length:matches.filter(row=>cruiseBuckets(row)===key).length)))),
                h('div',{className:'stw-row',role:'group','aria-label':t('railViewLabel')},
                  [['status','railByStatus'],['tag','railByTag']].map(([key,label])=>h('button',{type:'button',key,className:'stw-btn stw-cruise-view','aria-pressed':cruiseView===key,
                    onClick:()=>setCruiseView(key)},t(label))),
                  h('small',{className:'stw-cruise-count',role:'status'},fmt(t('railSeen'),{shown:shown.length,total:rows.length})))),
              editor ? h('details',{className:'stw-cruise-tag-tools'},h('summary',null,t('railTagTools')),editor) : null,
              snapshot === null && error === null ? h('div', { className: 'stw-note', role: 'status' }, t('loading')) : null,
              snapshot !== null && rows.length === 0 ? h('div', { className: 'stw-note' }, t('empty')) : null,
              rows.length>0 && !shown.length ? h('div',{className:'stw-note'},t('railNone')):null,
              cruiseView==='tag'
                ? h('div',{className:'stw-cruise-tags'},renderRowGroups(shown,group=>group.map((row,i)=>renderRowCard(row,i,true)),!filtering))
                : h('div',{className:'stw-cruise-grid'},groups.map(([key,label])=>{
                    const group=shown.filter(row=>cruiseBuckets(row)===key);
                    return group.length ? h('section',{className:'stw-cruise-lane',key,'data-stw-lane':key},
                      h('div',{className:'stw-cruise-lane-head'},h('h4',null,t(label)),h('span',null,group.length)),group.map((row,i)=>renderRowCard(row,i))) : null;
                  })));
          };
          const renderTabPages = () => h('div', { className: 'stw-main' },
            tabPanel('summary', 'stw-summary-page', renderSummaryPage()),
            tabPanel('list', 'stw-list-page', renderCruiseList()),
            tabPanel('chat', 'stw-chat-page', selected !== null
              ? h(React.Fragment,null,worklogLink&&localOrchestrationOwner(access)?h('div',{className:'stw-week-nav'},
                  h('button',{type:'button',className:'stw-btn',onClick:()=>{openWorklog(worklogLink);setWorklogLink(null);}},'打开本周工作')):null,renderDetail())
              : h('div', { className: 'stw-tab-empty' },
                  h('div', { className: 'stw-note' }, t('tabChatHint')),
                  h('div', { className: 'stw-row' },
                    h('button', { type: 'button', className: 'stw-btn stw-btn-primary', onClick: () => setTab('list') }, t('tabList'))))),
            tabPanel('plan', 'stw-plan', h(React.Fragment,null,
              activeTab==='plan'&&localOrchestrationOwner(access)?h('nav',{className:'stw-week-nav','aria-label':'日程视图'},
                h('button',{type:'button',className:'stw-btn','aria-pressed':planMode==='agenda',onClick:()=>setPlanMode('agenda')},'排班与时间线'),
                h('button',{type:'button',className:'stw-btn','aria-pressed':planMode==='worklog',onClick:()=>openWorklog()},'本周工作')):null,
              activeTab==='plan'&&(planMode!=='worklog'||!localOrchestrationOwner(access))?renderPlan():null,
              worklogMounted&&localOrchestrationOwner(access)?h('div',{hidden:activeTab!=='plan'||planMode!=='worklog'},
                h(WeeklyWorklog,{access,sid:stewardId,active:activeTab==='plan'&&planMode==='worklog',initialWeek:worklogJump?.key,initialNonce:worklogJump?.nonce})):null)),
            tabPanel('more', 'stw-more-panel', renderMorePage()),
            tabPanel('settings', 'stw-settings-panel', renderSessionSettings()));

          return h(React.Fragment, null,
            h('style', { dangerouslySetInnerHTML: { __html: CSS } }),
            h('div', { className: 'stw-page' },
              (access.mode === 'viewer' || (snapshot !== null && renderShareResult() !== null) || (snapshot !== null && (snapshot.sharesError || snapshot.snapshotHealth?.length)) || error !== null || noticeView)
                ? h('div', { className: 'stw-header-area' },
                access.mode === 'viewer'
                  ? h('div', { className: 'stw-banner' + (access.readOnly ? ' stw-banner-warn' : '') },
                      (access.readOnly ? t('readOnlyBanner') : t('writeBanner'))
                      + (access.expiresAt ? ' · ' + t('shareTtl') + '：' + formatIsoTime(access.expiresAt) : '')
                      + (access.reason ? ' · ' + String(access.reason) : ''))
                  : null,
                snapshot === null ? null : renderShareResult(),
                snapshot !== null && snapshot.sharesError ? h('div', { className: 'stw-notice stw-notice-warn', role: 'alert' }, t('shareProbeFail') + String(snapshot.sharesError)) : null,
                snapshot?.snapshotHealth?.length ? h('div', {className:'stw-notice stw-notice-warn',role:'status'}, t('snapshotPartial')) : null,
                error !== null ? h('div', { className: 'stw-notice stw-notice-error', role: 'alert' },
                  (snapshot !== null ? t('refreshFailKeep') : t('loadFail') + '：') + String(error),
                  h('div', { className: 'stw-row', style: { marginTop: '6px' } },
                    h('button', { type: 'button', className: 'stw-btn', disabled: refreshing, onClick: () => { void refresh({ force: true }); } }, t('retry')))) : null,
                noticeView)
                : null,
              // 0.3.7：按原型改成「左侧常用会话列表 + 右侧标签页/对话」两栏布局。
              // 窄屏时侧栏折到顶部（可手动收起）；原来的「列表」标签页仍保留完整卡片。
              h('div', { className: 'stw-shell' + (sideCollapsed ? ' stw-shell-side-hidden' : '') },
                h('aside', { className: 'stw-side' + (sideCollapsed ? ' stw-side-hidden' : ''), 'aria-label': t('summaryTableTitle') },
                  h('div', { className: 'stw-side-head' },
                    h('span', { className: 'stw-hint' }, t('summaryTotal', { n: rows.length })),
                    h('button', {
                      type: 'button', className: 'stw-btn stw-btn-ghost',
                      'aria-expanded': sideCollapsed ? 'false' : 'true',
                      onClick: () => setSideCollapsed((prev) => !prev),
                    }, sideCollapsed ? t('expand') : t('collapse'))),
                  sideCollapsed ? null : h('div', { className: 'stw-side-list' },
                    snapshot === null ? h('div', { className: 'stw-hint' }, t('loading')) : null,
                    snapshot !== null && rows.length === 0 ? h('div', { className: 'stw-hint' }, t('empty')) : null,
                    renderRowGroups(rows,group=>group.map((row) => {
                      if (!row || typeof row !== 'object') return null;
                      const isActive = selected === row.sessionId;
                      const display = row.display || row.alias || row.title || row.sessionId;
                      const pend = pendingSummary(row);
                      const sub = pend.length > 0
                        ? pend.join(' · ')
                        : row.background || (row.outlineFirstLine ? String(row.outlineFirstLine) : (modelLabelOf(row) || String(row.sessionId)));
                      const isStewardRow = Boolean(stewardId && row.sessionId === stewardId);
                      const showUnread = isStewardRow && unreadSteward;
                      return h('div',{className:'stw-side-entry',key:'side-'+row.sessionId},
                        h('button', {
                        type: 'button',
                        className: 'stw-side-item' + (isActive ? ' stw-side-item-active' : ''),
                        'aria-current': isActive ? 'true' : undefined,
                        ...listAction(row),
                      },
                        row.sessionId === stewardId ? renderAvatar(stewardAvatar, 'sm') : null,
                        h('span', { className: 'stw-side-item-body' },
                          h('span', { className: 'stw-side-item-top' },
                            h('span', { className: 'stw-side-item-name' }, String(display)),
                            showUnread
                              ? h('span', {
                                className: 'stw-side-unread', role: 'status',
                                title: t('unreadNew'), 'aria-label': t('unreadNew'),
                              }, null)
                              : null,
                            row.pinned ? h('span', { className: 'stw-side-pin' }, t('pinnedTag')) : null,
                            h('span', { className: 'stw-dot', style: { background: (STATUS_META[row.status] || {}).color || 'var(--dsw-alias-label-tertiary)' }, 'aria-hidden': true })),
                          h('span', { className: 'stw-side-item-sub' }, String(sub)))), rowMenuButton(row,true));
                    })))),
                h('div', { className: 'stw-shell-main' },
                  h('div', { className: 'stw-work-head' },
                    h('div', { className: 'stw-row' },
                      sideCollapsed ? h('button',{type:'button',className:'stw-btn','aria-expanded':false,onClick:()=>setSideCollapsed(false)},'展开会话栏') : null,
                      h('h2', { className: 'stw-title', style: { margin: '0', flex: '1 1 120px' } }, selectedRow ? String(selectedRow.display || selectedRow.alias || selectedRow.title || selectedRow.sessionId) : t('panel')),
                      h('button',{className:'stw-btn'+(decisionCount?' stw-btn-primary':''),onClick:()=>setDecisionOpen(true)},'管家决策'+(decisionCount?' · '+decisionCount:'')),
                      selectedRow && selectedRow.status ? statusBadge(selectedRow.status) : null,
                      h('span', { className: 'stw-conn' + (conn === 'live' ? '' : ' stw-conn-warn'), role: 'status' }, connLabel()),
                      h('span', { className: 'stw-space' }),
                      h('button', { type: 'button', className: 'stw-btn', disabled: refreshing, onClick: () => { void refresh({ force: true }); } }, refreshing ? t('refreshing') : t('refresh'))),
                    renderTabBar()),
                  overviewHtml !== null ? renderOverview() : renderTabPages())),
              reviewDecisions(),
              titleDialog(),
              rowMenuDialog(),
              renderPendingDialog(),
              renderShareOptionsDialog()));
        }

        // ───────────────────────── 会话头部快捷操作 ─────────────────────────

        function SessionActions({ sessionId }) {
          const [snapshot, setSnapshot] = React.useState(null);
          const [busy, setBusy] = React.useState(false);
          const [error, setError] = React.useState(null);
          const [opError, setOpError] = React.useState(null);
          const [confirm, setConfirm] = React.useState(null);
          const aliveRef = React.useRef(true);
          const busyRef = React.useRef(false);
          const timerRef = React.useRef(null);

          const load = React.useCallback(async () => {
            try {
              const value = await call('snapshot');
              if (!aliveRef.current) return;
              if (value && Array.isArray(value.rows)) {
                setSnapshot(value);
                // 读取成功只清掉读取错误；手动操作的错误留给下一次操作时清
                setError(null);
              } else {
                setError('快照格式不对');
              }
            } catch (err) {
              // 保留旧数据，同时把错误显示出来
              if (aliveRef.current) setError(errorMessage(err));
            }
          }, []);

          React.useEffect(() => {
            aliveRef.current = true;
            setSnapshot(null);
            setError(null);
            setOpError(null);
            setBusy(false);
            busyRef.current = false;
            setConfirm(null);
            clearTimeout(timerRef.current);
            void load();
            const timer = setInterval(() => {
              if (typeof document !== 'undefined' && document.hidden) return;
              void load();
            }, REFRESH_MS);
            return () => {
              aliveRef.current = false;
              clearInterval(timer);
              clearTimeout(timerRef.current);
            };
          }, [sessionId, load]);

          // 确认按钮 8 秒没点就自动收起，避免一直挂着误触
          React.useEffect(() => {
            clearTimeout(timerRef.current);
            if (confirm === null) return undefined;
            timerRef.current = setTimeout(() => {
              if (aliveRef.current) setConfirm(null);
            }, 8000);
            return () => clearTimeout(timerRef.current);
          }, [confirm, sessionId]);

          if (sessionId === null || sessionId === undefined) return null;

          const rows = snapshot && Array.isArray(snapshot.rows) ? snapshot.rows : [];
          const watched = rows.some((row) => row && row.sessionId === sessionId);
          const isSteward = Boolean(snapshot && snapshot.stewardId === sessionId);

          const run = async (fn, clearConfirm) => {
            if (busyRef.current) return;
            busyRef.current = true;
            setBusy(true);
            setOpError(null);
            if (clearConfirm) setConfirm(null);
            try {
              await fn();
              if (aliveRef.current) {
                await load();
              }
            } catch (err) {
              if (aliveRef.current) setOpError(errorMessage(err));
            } finally {
              busyRef.current = false;
              if (aliveRef.current) setBusy(false);
            }
          };

          const toggleWatch = () => {
            void run(async () => {
              if (watched) await call('watch.remove', { sessionId });
              else await call('watch.add', { sessionId });
            }, true);
          };

          const toggleSteward = () => {
            void run(async () => {
              if (isSteward) await call('adopt', { sessionId, clear: true });
              else await call('adopt', { sessionId });
            }, true);
          };

          const pending = confirm !== null;
          const confirmLabel = confirm === 'steward'
            ? (isSteward ? fmt(t('confirmAdoptClear'), { id: sessionId }) : t('confirmAdoptShort'))
            : (watched ? t('confirmUnwatch') : t('confirmWatch'));
          return h(React.Fragment, null,
            h('style', { dangerouslySetInnerHTML: { __html: CSS } }),
            h('div', { className: 'stw-actions' },
              pending ? h(React.Fragment, null,
                h('span', { className: 'stw-hint' }, String(confirmLabel || t('confirmTip'))),
                h('button', {
                  type: 'button', className: 'stw-btn stw-btn-primary',
                  disabled: busy,
                  onClick: () => { if (confirm === 'steward') toggleSteward(); else toggleWatch(); },
                }, busy ? t('refreshing') : t('confirm')),
                h('button', { type: 'button', className: 'stw-btn', disabled: busy, onClick: () => { setConfirm(null); clearTimeout(timerRef.current); } }, t('cancel'))) : h(React.Fragment, null,
                h('button', {
                  type: 'button', className: 'stw-btn',
                  disabled: busy || snapshot === null,
                  'aria-pressed': watched ? 'true' : 'false',
                  style: watched ? { color: 'var(--dsw-alias-brand-primary)', borderColor: 'var(--dsw-alias-brand-primary)' } : undefined,
                  onClick: () => { setConfirm('watch'); },
                }, h(StarIcon, { filled: watched }), h('span', null, busy ? '…' : (watched ? t('unwatch') : t('addSession')))),
                h('button', {
                  type: 'button', className: 'stw-btn',
                  disabled: busy || snapshot === null,
                  'aria-pressed': isSteward ? 'true' : 'false',
                  style: isSteward ? { color: 'var(--dsw-alias-brand-primary)', borderColor: 'var(--dsw-alias-brand-primary)' } : undefined,
                  onClick: () => { setConfirm('steward'); },
                }, busy ? '…' : (isSteward ? t('adoptCancel') : t('adopt')))),
              (error !== null ? h('span', { className: 'stw-actions-error', role: 'alert' }, String(error)) : null),
              (opError !== null ? h('span', { className: 'stw-actions-error', role: 'alert' }, String(opError)) : null)));
        }

        // ───────────────────────── 注册槽位 ─────────────────────────
        // 之前重做面板时把这三段弄丢了：只注册了字典，没注册任何槽位，
        // 所以主面板、侧栏图标、会话头部按钮全都不出现。必须挂在 ctx.effect 里
        // 才能随插件卸载自动清理，也才能在槽位就绪后重新注入。

        ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
        }, PanelApp)), 'steward: main panel');

        ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 6,
          label: () => t('panel'),
          locale: NS,
        }, PanelIcon)), 'steward: sidebar icon');

        // 0.3.10：宿主侧栏面板行的行尾内容（红点）——展开态在标题后、折叠窄栏在图标右上角。
        // 这是宿主官方槽位，不再把红点画在 sidebar.panellist 图标 SVG 里（那条路依赖面板挂载且会被宿主缓存）。
        ctx.effect(() => ctx.slots.inject('sidebar.panellist.trailing', () => ctx.slots.register({
          name: 'sidebar.panellist.trailing',
          id: PANEL_ID,
          locale: NS,
        }, SidebarTrailing)), 'steward: sidebar trailing');

        ctx.effect(() => ctx.slots.inject('conversation.session.header.actions', () => ctx.slots.register({
          name: 'conversation.session.header.actions',
          id: 'steward-session-actions',
          order: 6,
          label: () => t('panel'),
          locale: NS,
        }, SessionActions)), 'steward: session header actions');

        // 测试/排查用的只读钩子（挂在 globalThis，不暴露到页面 DOM）
        globalThis.__stewardInternals = {
          buildChildTree, parseTurns, isSafeQrSvg, formatIsoTime, formatTime, fmt,
          simpleTurns, avatarKind,
          renderMarkdown, safeMarkdownHref, markdownBlocks,
          errorMessage, errorFromPayload, unwrapResult, findRowInSnapshot,
          flattenTree, questionKey, modelOptionsFromCatalog,
          mergeSnapshot, pickNextSelected, turnsOfDetail, formatDiagnostic, isReadOnlyAccess,
          isChatAtBottom, chatDistanceToBottom, chatAutoScroll, lastAssistantSignature, stewardUnreadState, CHAT_BOTTOM_THRESHOLD,
          activeTurnFromScroll, chatReadingThreshold, lastTurnFromScroll, turnScrollTarget,
          matchOutlineHeading, parseOutlineSections, OUTLINE_SECTION_DEFS,
          refreshSidebarUnread, SidebarTrailing, iconUnread, sidebarView, sidebarCheck,
          autoStewardSelection,
          call, openFollowStream, detectAccess,
          activeHeat, cruiseBuckets, cruiseMatches,
          setRuntimeCtx(ctx) { runtimeCtx = ctx; },
          PanelApp, WeeklyWorklog, OwnerImages, OwnerOrchestration, orchestrationView, localOrchestrationOwner, SessionActions, StarIcon, PanelIcon, zh, en, CSS,
        };
      },
    };
  },
});
