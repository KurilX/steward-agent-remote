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
 * 窄屏（< 900px）：单列；选中会话后列表让位给详情，返回按钮回总览。
 * 宽屏（>= 900px）：左列表 + 右详情，两栏各自滚动。
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-steward',
  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NS = 'steward';
    const PANEL_ID = 'steward';
    const API = '/api/steward';
    const REFRESH_MS = 5000;
    const MAX_TURNS = 20;
    const TURN_STEP = 10;
    const MAX_TTL = 10080;
    const TTL_PRESETS = [30, 120, 720, 1440, 10080];

    // ───────────────────────────── 文案 ─────────────────────────────

    const zh = {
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
      openUnavailable: '这里没有工作区导航（手机端常见），这个按钮暂时用不了。',
      unwatch: '移出常用',
      pin: '置顶',
      unpin: '取消置顶',
      renamed: '名字已更新',
      detail: '详情',
      back: '← 返回总览',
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
      outlineTitle: '提纲（手动生成、可改、持久化）',
      outlineEmpty: '还没生成过提纲。点「生成骨架」拿一版，改完点「保存」。',
      outlineDraft: '生成骨架',
      outlineDrafting: '生成中…',
      outlineDraftDone: '骨架已生成，改完记得保存。',
      outlineSave: '保存提纲',
      outlineSaving: '保存中…',
      outlineSaved: '提纲已保存',
      outlineDirty: '有还没保存的改动',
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
      rename: '改名',
      renameSave: '保存名字',
      aliasPlaceholder: '别名（留空 = 用原会话标题）',
      // 详情 / 轮次
      turnTitle: '第 {n} 轮',
      plainText: '会话内容',
      noTurns: '这个会话还没有可读的轮次。',
      turnsShown: '已显示 {shown} / 共 {total} 轮',
      turnsShownUnknown: '已显示 {shown} 轮',
      truncated: '更早的内容被截断了，只保留了最近的原文。',
      loadMore: '加载更多轮次',
      turnsMax: '一次最多显示 20 轮。',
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
      outlineDraftFail: '生成骨架失败：',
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
    };

    const en = {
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
      openUnavailable: 'Workspace navigation is not available here (common on phones).',
      unwatch: 'Unwatch',
      pin: 'Pin',
      unpin: 'Unpin',
      renamed: 'Name updated',
      detail: 'Detail',
      back: '← Back to overview',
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
      outlineTitle: 'Outline (manual, editable, persisted)',
      outlineEmpty: 'No outline yet. Press "Draft" for a skeleton, edit it, then Save.',
      outlineDraft: 'Draft',
      outlineDrafting: 'Drafting…',
      outlineDraftDone: 'Skeleton drafted — edit it, then save.',
      outlineSave: 'Save outline',
      outlineSaving: 'Saving…',
      outlineSaved: 'Outline saved',
      outlineDirty: 'Unsaved changes',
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
      rename: 'Rename',
      renameSave: 'Save name',
      aliasPlaceholder: 'Alias (leave empty to use the session title)',
      turnTitle: 'Turn {n}',
      plainText: 'Conversation',
      noTurns: 'This session has no readable turns yet.',
      turnsShown: 'Showing {shown} of {total} turns',
      turnsShownUnknown: 'Showing {shown} turns',
      truncated: 'Earlier content was truncated; only the most recent text is kept.',
      loadMore: 'Load more turns',
      turnsMax: 'At most 20 turns at once.',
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
      outlineDraftFail: 'Could not draft the outline: ',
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
    };

    // ───────────────────────────── 样式 ─────────────────────────────

    const CSS = [
      '.stw-page *,.stw-page *::before,.stw-page *::after,.stw-actions *{box-sizing:border-box}',
      '.stw-page{height:100%;min-height:0;min-width:0;display:flex;flex-direction:column;overflow:hidden;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);font-size:14px;line-height:1.55}',
      '.stw-header-area{flex:0 0 auto;min-width:0;display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l2);max-height:55%;overflow-y:auto}',
      '.stw-header{display:flex;flex-wrap:wrap;gap:8px;align-items:center;min-width:0}',
      '.stw-title{margin:0;font-size:18px;line-height:1.3;font-weight:650;min-width:0;overflow-wrap:anywhere}',
      '.stw-sub{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);min-width:0;overflow-wrap:anywhere}',
      '.stw-grow{flex:1 1 auto;min-width:0}',
      '.stw-space{flex:1 1 auto;min-width:0}',
      '.stw-hint{font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary);min-width:0;overflow-wrap:anywhere}',
      '.stw-strong{font-weight:600;min-width:0;overflow-wrap:anywhere}',
      '.stw-code{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-tertiary);min-width:0;overflow-wrap:anywhere;word-break:break-all}',
      '.stw-btn{appearance:none;-webkit-appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:40px;max-width:100%;margin:0;padding:8px 12px;border-radius:10px;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.35;text-align:left;white-space:normal;overflow-wrap:anywhere;cursor:pointer}',
      '.stw-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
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
      '.stw-input,.stw-select,.stw-textarea{display:block;width:100%;min-width:0;max-width:100%;min-height:40px;margin:0;padding:8px 10px;border-radius:10px;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:1.5}',
      '.stw-textarea{resize:vertical;min-height:84px;white-space:pre-wrap;overflow-wrap:anywhere}',
      '.stw-check{display:inline-flex;align-items:center;gap:8px;min-height:40px;padding:4px 0;font-size:13px;cursor:pointer;min-width:0}',
      '.stw-check input{width:18px;height:18px;margin:0;flex:0 0 auto;accent-color:var(--dsw-alias-brand-primary)}',
      '.stw-note{padding:8px 10px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);font-size:13px;line-height:1.6;min-width:0;overflow-wrap:anywhere;white-space:pre-wrap}',
      '.stw-notice{padding:8px 10px;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);font-size:13px;line-height:1.55;min-width:0;overflow-wrap:anywhere;white-space:pre-wrap}',
      '.stw-notice-success{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}',
      '.stw-notice-warn{border-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary)}',
      '.stw-notice-error{border-color:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}',
      '.stw-notice-info{border-color:var(--dsw-alias-border-l3);color:var(--dsw-alias-label-secondary)}',
      '.stw-main{flex:1 1 auto;min-height:0;min-width:0;display:flex;flex-direction:column;overflow-y:auto}',
      '.stw-list{display:flex;flex-direction:column;gap:10px;padding:12px;min-width:0}',
      '.stw-side{display:flex;flex-direction:column;gap:12px;padding:12px;min-width:0}',
      '.stw-side-empty{display:none}',
      '.stw-card{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:12px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);min-width:0}',
      '.stw-card-active{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-active)}',
      '.stw-card-child{background:var(--dsw-alias-bg-layer-2)}',
      '.stw-card-main{display:flex;flex-direction:column;gap:6px;width:100%;min-width:0;margin:0;padding:0;border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}',
      '.stw-card-main:disabled{opacity:0.6;cursor:default}',
      '.stw-card-top{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;min-width:0}',
      '.stw-name{font-size:15px;line-height:1.4;font-weight:600;min-width:0;flex:1 1 auto;overflow-wrap:anywhere}',
      '.stw-badge{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);font-size:12px;line-height:1.5;white-space:nowrap;flex:0 0 auto}',
      '.stw-dot{display:inline-block;width:8px;height:8px;border-radius:50%;flex:0 0 auto}',
      '.stw-chip{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);min-width:0;overflow-wrap:anywhere}',
      '.stw-pending{font-size:13px;line-height:1.5;font-weight:600;color:var(--dsw-alias-state-warn-primary);min-width:0;overflow-wrap:anywhere}',
      '.stw-tree{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.stw-node{display:flex;flex-direction:column;gap:6px;min-width:0}',
      '.stw-section{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.stw-section-title{font-size:15px;line-height:1.4;font-weight:650;min-width:0;overflow-wrap:anywhere}',
      '.stw-block{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:12px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);min-width:0}',
      '.stw-block-warn{border-color:var(--dsw-alias-state-warn-primary)}',
      '.stw-block-error{border-color:var(--dsw-alias-state-error-primary)}',
      '.stw-pre{font-size:13px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;min-width:0;max-width:100%;padding:8px 10px;border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}',
      '.stw-turn{display:flex;flex-direction:column;gap:6px;min-width:0}',
      '.stw-turn-head{font-size:12px;font-weight:600;color:var(--dsw-alias-label-tertiary);letter-spacing:0.02em}',
      '.stw-msg{display:flex;flex-direction:column;gap:2px;min-width:0;padding:8px 10px;border-radius:10px;background:var(--dsw-alias-bg-layer-2);border:1px solid transparent}',
      '.stw-msg-user{border-color:var(--dsw-alias-border-l2)}',
      '.stw-msg-assistant{background:var(--dsw-alias-bg-layer-1);border-color:var(--dsw-alias-border-l3)}',
      '.stw-msg-tool{background:var(--dsw-alias-bg-skeleton)}',
      '.stw-msg-who{font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary)}',
      '.stw-msg-body{font-size:14px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;min-width:0}',
      '.stw-msg-note{font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary);padding:2px 0;white-space:pre-wrap;overflow-wrap:anywhere}',
      '.stw-msg-result{font-size:13px;line-height:1.6;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere;min-width:0;padding:2px 0}',
      '.stw-msg-text{font-size:14px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;min-width:0}',
      '.stw-q{display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.stw-q-title{font-size:14px;line-height:1.55;font-weight:600;min-width:0;overflow-wrap:anywhere}',
      '.stw-options{display:flex;flex-direction:column;gap:6px;min-width:0}',
      '.stw-option{display:flex;flex-direction:column;align-items:flex-start;gap:2px;width:100%;min-height:44px;padding:8px 10px;border-radius:10px;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font:inherit;text-align:left;cursor:pointer;min-width:0;overflow-wrap:anywhere}',
      '.stw-option:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}',
      '.stw-option[aria-checked="true"]{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-active)}',
      '.stw-option:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.stw-option:disabled{opacity:0.5;cursor:not-allowed}',
      '.stw-option-label{font-size:14px;font-weight:600;line-height:1.45;min-width:0;overflow-wrap:anywhere}',
      '.stw-option-desc{font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary);min-width:0;overflow-wrap:anywhere}',
      '.stw-share{display:flex;flex-direction:column;gap:10px;min-width:0}',
      '.stw-share-warn{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px;font-size:13px;line-height:1.5;color:var(--dsw-alias-state-warn-primary);min-width:0;overflow-wrap:anywhere}',
      '.stw-link{color:var(--dsw-alias-brand-primary);font-size:13px;line-height:1.5;overflow-wrap:anywhere;word-break:break-all;min-width:0}',
      '.stw-qr{width:100%;max-width:240px;margin:0 auto;padding:8px;border-radius:10px;background:#fff;color:#000;min-width:0}',
      '.stw-qr svg{display:block;width:100%;height:auto}',
      '.stw-share-item{display:flex;flex-direction:column;gap:8px;padding:10px 0;border-top:1px solid var(--dsw-alias-border-l2);min-width:0}',
      '.stw-overlay{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,0.55);overflow-y:auto}',
      '.stw-dialog{width:min(460px,100%);max-height:86vh;overflow-y:auto;display:flex;flex-direction:column;gap:12px;padding:16px;border-radius:14px;border:1px solid var(--dsw-alias-border-l3);background:var(--dsw-alias-bg-elevated);color:var(--dsw-alias-label-primary);min-width:0;box-shadow:0 12px 40px rgba(0,0,0,0.35)}',
      '.stw-dialog-title{font-size:16px;line-height:1.4;font-weight:650;min-width:0;overflow-wrap:anywhere}',
      '.stw-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0;max-width:100%}',
      '.stw-actions .stw-btn{min-height:40px;padding:6px 10px}',
      '.stw-actions-error{flex:1 1 100%;font-size:12px;line-height:1.5;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}',
      '.stw-back{display:inline-flex}',
      '@media (max-width:899px){.stw-main.stw-detail-open .stw-list{display:none}.stw-list{display:flex}.stw-side-empty{display:none}}',
      '@media (min-width:900px){.stw-main{display:grid;grid-template-columns:minmax(300px,390px) minmax(0,1fr);overflow:hidden;align-items:stretch}.stw-list{overflow-y:auto;min-height:0;border-right:1px solid var(--dsw-alias-border-l2)}.stw-side{overflow-y:auto;min-height:0}.stw-side-empty{display:flex}.stw-back{display:none}}',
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
      return out;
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
    async function call(op, body) {
      const request = { op, body: body || {} };
      const connection = runtimeCtx && typeof runtimeCtx.get === 'function' ? runtimeCtx.get('connection') : null;
      const rpc = connection && connection.rpc && typeof connection.rpc.call === 'function' ? connection.rpc : null;
      if (rpc) {
        let result;
        try {
          result = await rpc.call('/api', 'steward/call', { args: { request } });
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

    /** 只把「看起来就是 qrcode 库吐出的纯 <svg>」交给 dangerouslySetInnerHTML。 */
    function isSafeQrSvg(svg) {
      return typeof svg === 'string'
        && svg.trim().startsWith('<svg')
        && !/<script/i.test(svg)
        && !/\son\w+\s*=/i.test(svg);
    }

    const STATUS_META = {
      working: { labelKey: 'status_working', color: 'var(--dsw-alias-state-warn-primary)' },
      'needs-you': { labelKey: 'status_needs', color: 'var(--dsw-alias-state-error-primary)' },
      queued: { labelKey: 'status_queued', color: 'var(--dsw-alias-brand-primary)' },
      idle: { labelKey: 'status_idle', color: 'var(--dsw-alias-state-success-primary)' },
      cold: { labelKey: 'status_cold', color: 'var(--dsw-alias-label-secondary)' },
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
        // buildDetail 的 assistant/工具行可能带前导空格（测试/旧日志也是），统一按 trim 后识别
        if (/^👤/.test(trimmed)) { add({ kind: 'user', text: trimmed.replace(/^👤\s?/, '') }); continue; }
        if (/^🐳/.test(trimmed)) { add({ kind: 'assistant', text: trimmed.replace(/^🐳\s?/, '') }); continue; }
        if (/^🔧/.test(trimmed)) { add({ kind: 'tool', text: trimmed.replace(/^🔧\s?/, '') }); continue; }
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

    return {
      inject: ['slots', 'locale', 'uiWorkspace'],
      apply(ctx) {
        runtimeCtx = ctx;
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'steward: dictionaries');
        const t = ctx.locale.bind(NS);

        /** 打开某会话（viewer 端没有 uiWorkspace 时禁用按钮，不假装能跳）。 */
        const openSession = (sessionId) => {
          try {
            if (ctx.uiWorkspace && typeof ctx.uiWorkspace.openSession === 'function') {
              ctx.uiWorkspace.openSession(sessionId);
              return true;
            }
          } catch (_error) { /* 手机端可能没有工作区导航 */ }
          return false;
        };
        const canOpenSession = Boolean(ctx.uiWorkspace && typeof ctx.uiWorkspace.openSession === 'function');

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
          const [detailTurns, setDetailTurns] = React.useState(10);
          const [showTools, setShowTools] = React.useState(true);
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

          const aliveRef = React.useRef(true);
          const selectedRef = React.useRef(null);
          const detailSeqRef = React.useRef(0);
          const dirtyRef = React.useRef(false);
          const dirtyVersionRef = React.useRef(0);
          const refreshBusyRef = React.useRef(false);
          const busyRef = React.useRef(false);
          const detailQueryRef = React.useRef({ turns: 10, includeTools: true });

          // ── 数据加载 ──

          const refresh = React.useCallback(async () => {
            if (refreshBusyRef.current) return { ok: false, skipped: true };
            refreshBusyRef.current = true;
            if (aliveRef.current) setRefreshing(true);
            try {
              const value = await call('snapshot');
              if (!aliveRef.current) return { ok: false, skipped: true };
              if (value && Array.isArray(value.rows)) {
                setSnapshot(value);
                setError(null);
                return { ok: true, value };
              }
              setError('快照格式不对');
              return { ok: false };
            } catch (err) {
              // 保留旧 snapshot；没有旧数据时由渲染层显示整页错误 + 重试
              if (aliveRef.current) setError(errorMessage(err));
              return { ok: false, error: err };
            } finally {
              refreshBusyRef.current = false;
              if (aliveRef.current) setRefreshing(false);
            }
          }, []);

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

          const loadDetail = React.useCallback(async (sessionId, options) => {
            const opts = options || {};
            const turns = typeof opts.turns === 'number' ? opts.turns : detailQueryRef.current.turns;
            const includeTools = typeof opts.includeTools === 'boolean' ? opts.includeTools : detailQueryRef.current.includeTools;
            const seq = ++detailSeqRef.current;
            detailQueryRef.current = { sessionId, turns, includeTools };
            if (!opts.silent && aliveRef.current) setDetailLoading(true);
            try {
              const value = await call('detail', { sessionId, turns, includeTools });
              if (!aliveRef.current || seq !== detailSeqRef.current || selectedRef.current !== sessionId) return;
              setDetail(value && typeof value === 'object' ? value : null);
              setDetailError(null);
              // 只有用户没在编辑提纲时，才用服务端已存提纲刷新草稿
              if (!dirtyRef.current) {
                const stored = value && value.outline && value.outline.outline !== undefined ? value.outline.outline : '';
                setOutlineDraftText(stored === null || stored === undefined ? '' : String(stored));
                setOutlineDirty(false);
              }
            } catch (err) {
              if (!aliveRef.current || seq !== detailSeqRef.current || selectedRef.current !== sessionId) return;
              setDetailError(errorMessage(err));
              setDetail((prev) => (prev && prev.sessionId === sessionId ? prev : null));
            } finally {
              if (aliveRef.current && seq === detailSeqRef.current) setDetailLoading(false);
            }
          }, []);

          const reloadDetail = React.useCallback((silent) => {
            const sid = selectedRef.current;
            if (sid === null) return;
            void loadDetail(sid, { silent: Boolean(silent) });
          }, [loadDetail]);

          // 首次加载 + 5 秒轮询 + 回到前台时刷新
          React.useEffect(() => {
            aliveRef.current = true;
            void refresh();
            void loadCatalog();
            const tick = () => {
              if (typeof document !== 'undefined' && document.hidden) return;
              void refresh();
              if (selectedRef.current !== null) void loadDetail(selectedRef.current, { silent: true });
            };
            const timer = setInterval(tick, REFRESH_MS);
            if (typeof document !== 'undefined') document.addEventListener('visibilitychange', tick);
            return () => {
              aliveRef.current = false;
              clearInterval(timer);
              if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', tick);
            };
          }, [refresh, loadDetail, loadCatalog]);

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
            if (value && Array.isArray(value.rows)) setSnapshot(value);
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
            if (selectedRef.current === sessionId) return;
            selectedRef.current = sessionId;
            setSelected(sessionId);
            detailSeqRef.current += 1;
            detailQueryRef.current = { turns: 10, includeTools: true };
            setDetail(null);
            setDetailError(null);
            setDetailLoading(true);
            setDetailTurns(10);
            setShowTools(true);
            resetOutlineEditing();
            setRenaming(false);
            setRenameDraft('');
            setAnswerDraft({});
            setNotice(null);
            void loadDetail(sessionId, { turns: 10, includeTools: true });
          };

          const backToList = () => {
            selectedRef.current = null;
            detailSeqRef.current += 1;
            setSelected(null);
            setDetail(null);
            setDetailError(null);
            setDetailLoading(false);
            resetOutlineEditing();
            setRenaming(false);
            setRenameDraft('');
            setAnswerDraft({});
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
            if (res.ok && selectedRef.current === sessionId) backToList();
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

          const renderOverview = async () => {
            await run(async () => {
              const value = await call('image.render', { format: 'png' });
              return value;
            }, (value) => {
              const fallback = Boolean(value && value.format === 'html');
              return {
                tone: fallback ? 'warn' : 'success',
                text: value && value.message ? String(value.message) : t('ok'),
              };
            }, t('imageFail'));
          };

          // ── 分享 ──

          const loadQr = async (link) => {
            if (!link) return;
            try {
              const value = await call('share.qr', { link });
              if (!aliveRef.current) return;
              if (value && isSafeQrSvg(value.qr)) {
                setQr({ link, svg: value.qr.trim() });
              } else {
                setNotice({ tone: 'error', text: t('qrMissing') });
              }
            } catch (err) {
              if (aliveRef.current) setNotice({ tone: 'error', text: errorMessage(err) || t('qrMissing') });
            }
          };

          const openShareOptions = () => {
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
            const res = await run(async () => {
              // 真正的分享创建只在这里发生，而且必须由用户在确认弹层里点确认
              return await call('share.create', { sessionMode: action.mode, ttlMinutes: action.ttlMinutes });
            }, (value) => ({ tone: 'success', text: value && value.message ? String(value.message) : t('shareCreated') }), t('shareCreateFail'));
            if (!res.ok) return;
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

          // ── 待答提问 ──

          const updateAnswer = (callId, qid, updater) => {
            setAnswerDraft((prev) => {
              const byCall = { ...(prev[callId] || {}) };
              const current = byCall[qid] && typeof byCall[qid] === 'object' ? byCall[qid] : { selected: [], custom: '' };
              byCall[qid] = updater(current);
              return { ...prev, [callId]: byCall };
            });
          };

          const toggleOption = (callId, qid, question, label) => {
            updateAnswer(callId, qid, (current) => {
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

          const setCustomAnswer = (callId, qid, value) => {
            updateAnswer(callId, qid, (current) => ({ ...current, custom: value }));
          };

          const dropAnswerDraft = (callId) => {
            setAnswerDraft((prev) => {
              if (!prev || !Object.prototype.hasOwnProperty.call(prev, callId)) return prev;
              const next = { ...prev };
              delete next[callId];
              return next;
            });
          };

          const submitAnswers = async (hit) => {
            const sessionId = selectedRef.current;
            const callId = hit.callId;
            if (sessionId === null || callId === undefined || callId === null) return;
            if (answerBusy[callId]) return;
            const questions = Array.isArray(hit.questions) ? hit.questions : [];
            if (questions.length === 0) {
              setNotice({ tone: 'warn', text: t('answerNoQuestions') });
              return;
            }
            const draft = answerDraft[callId] || {};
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
            setAnswerBusy((prev) => ({ ...prev, [callId]: true }));
            setNotice(null);
            try {
              const result = await call('answer', { sessionId, callId, answers });
              if (!aliveRef.current) return;
              const status = result && typeof result === 'object' ? result.status : undefined;
              const message = result && typeof result === 'object' && result.message ? String(result.message) : '';
              if (status === 'answered') {
                setNotice({ tone: 'success', text: message || t('answered') });
                dropAnswerDraft(callId);
                void refresh();
                reloadDetail(true);
              } else if (status === 'stale') {
                setNotice({ tone: 'warn', text: t('answerStale') });
                dropAnswerDraft(callId);
                void refresh();
                reloadDetail(true);
              } else if (status === 'queued') {
                setNotice({ tone: 'warn', text: t('answerQueued') });
              } else {
                setNotice({ tone: 'error', text: (t('answerFail') + (message || String(status || t('unknown')))) });
              }
            } catch (err) {
              if (aliveRef.current) setNotice({ tone: 'error', text: t('answerFail') + errorMessage(err) });
            } finally {
              if (aliveRef.current) {
                setAnswerBusy((prev) => {
                  const next = { ...prev };
                  delete next[callId];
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
              return await call('model.set', { sessionId: action.sessionId, provider: action.provider, model: action.model });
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
              setTargetModel('');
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
              // 新总管家可能不在 watch 里：不强制加入名单，只刷新
              void refresh();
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
            const res = await run(async () => {
              return await call('ask', { sessionId, text, mode });
            }, () => ({ tone: 'success', text: mode === 'steer' ? t('askSentSteer') : t('askSentQueue') }), t('askFail'));
            if (res.ok) {
              setAskText('');
              void refresh();
              if (selectedRef.current === sessionId) reloadDetail(true);
            }
            // 失败：保留 askText，不替用户清空
          };

          // ── 详情加载控制 ──

          const toggleTools = () => {
            const next = !showTools;
            setShowTools(next);
            const sid = selectedRef.current;
            if (sid !== null) void loadDetail(sid, { turns: detailTurns, includeTools: next });
          };

          const loadMoreTurns = () => {
            if (detailTurns >= MAX_TURNS) return;
            const next = Math.min(MAX_TURNS, detailTurns + TURN_STEP);
            setDetailTurns(next);
            const sid = selectedRef.current;
            if (sid !== null) void loadDetail(sid, { turns: next, includeTools: showTools });
          };

          const retryDetail = () => {
            const sid = selectedRef.current;
            if (sid !== null) void loadDetail(sid, { turns: detailTurns, includeTools: showTools });
          };

          // ── 派生数据 ──

          const rows = snapshot && Array.isArray(snapshot.rows) ? snapshot.rows : [];
          const suggestions = snapshot && Array.isArray(snapshot.suggestions) ? snapshot.suggestions : [];
          const suggestPool = snapshot && Array.isArray(snapshot.suggestPool) ? snapshot.suggestPool : [];
          const shares = snapshot && Array.isArray(snapshot.shares) ? snapshot.shares : [];
          const stewardId = snapshot ? snapshot.stewardId : null;
          const stewardRow = stewardId ? rows.find((row) => row.sessionId === stewardId) : null;
          const stewardName = stewardId ? (stewardRow && (stewardRow.display || stewardRow.alias || stewardRow.title) || stewardId) : null;

          const selectedFound = selected !== null ? findRowInSnapshot(rows, selected) : null;
          const selectedRow = selectedFound ? selectedFound.row : null;
          const selectedIsTop = Boolean(selectedFound && selectedFound.top);
          const modelOptions = modelOptionsFromCatalog(catalog);
          const attention = detail && Array.isArray(detail.attention) ? detail.attention : [];
          const parsedTurns = detail ? parseTurns(detail.text) : [];
          const shownTurns = detail && Array.isArray(detail.turns) ? detail.turns.length : 0;
          const totalTurns = detail && typeof detail.totalTurns === 'number' ? detail.totalTurns : null;
          const hasMoreTurns = detailTurns < MAX_TURNS && (totalTurns !== null ? shownTurns < totalTurns : shownTurns >= detailTurns) && shownTurns > 0;
          const shareLink = shareResult && shareResult.link ? shareResult.link : '';
          const shareQrSvg = shareResult && isSafeQrSvg(shareResult.qr)
            ? shareResult.qr.trim()
            : (qr && shareLink && qr.link === shareLink ? qr.svg : null);

          // ───────────── 渲染：小组件（普通函数，不是新组件类型，不会丢状态） ─────────────

          const statusBadge = (status) => {
            const meta = STATUS_META[status] || { labelKey: 'status_cold', color: 'var(--dsw-alias-label-secondary)' };
            return h('span', { className: 'stw-badge', style: { color: meta.color } },
              h('span', { className: 'stw-dot', style: { background: meta.color }, 'aria-hidden': true }),
              h('span', null, t(meta.labelKey)));
          };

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
            const sessionId = selected;
            const callId = hit.callId;
            const busyHere = Boolean(answerBusy[callId]);
            const draft = answerDraft[callId] || {};
            const questions = Array.isArray(hit.questions) ? hit.questions : [];
            const fieldsetTitle = [hit.header || t('answerTitle'), hit.text].filter((part) => part && String(part).trim() !== '').join(' · ');
            return h('div', { key: 'q-' + (callId || index), className: 'stw-block', role: 'group', 'aria-label': t('answerTitle') },
              h('div', { className: 'stw-strong' }, fieldsetTitle || t('answerTitle')),
              hit.header && hit.text ? h('div', { className: 'stw-hint' }, String(hit.header)) : null,
              questions.length === 0 ? h('div', { className: 'stw-hint' }, t('answerNoQuestions')) : null,
              questions.map((q, qi) => {
                const qid = questionKey(q, qi);
                const state = draft[qid] && typeof draft[qid] === 'object' ? draft[qid] : { selected: [], custom: '' };
                const selectedList = Array.isArray(state.selected) ? state.selected : [];
                const options = Array.isArray(q.options) ? q.options : [];
                const multi = Boolean(q.multiSelect);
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
                      disabled: busyHere,
                      onClick: () => { toggleOption(callId, qid, { multiSelect: multi }, label); },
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
                    disabled: busyHere,
                    onChange: (event) => { setCustomAnswer(callId, qid, event && event.target ? String(event.target.value) : ''); },
                  }));
              }),
              h('div', { className: 'stw-row' },
                h('button', {
                  type: 'button', className: 'stw-btn stw-btn-primary',
                  disabled: busyHere || busy || questions.length === 0,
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
            return h('div', { className: 'stw-section' },
              h('div', { className: 'stw-section-title' }, t('attention')),
              list.length === 0
                ? h('div', { className: 'stw-hint' }, t('noAttention'))
                : list);
          };

          // ───────────── 渲染：列表 ─────────────

          const countSubtree = (node) => {
            const kids = Array.isArray(node.children) ? node.children : [];
            let n = 0;
            for (const kid of kids) n += 1 + countSubtree(kid);
            return n;
          };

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
                  borderLeft: '2px solid var(--dsw-alias-border-l3)',
                } : undefined,
                'data-depth': String(node.indent),
              },
              h('div', { className: 'stw-card stw-card-child' + (isActive ? ' stw-card-active' : '') },
                h('button', {
                  type: 'button',
                  className: 'stw-card-main',
                  'aria-current': isActive ? 'true' : undefined,
                  onClick: () => selectSession(child.sessionId),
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
                child.outlineFirstLine ? h('div', { className: 'stw-chip' }, String(child.outlineFirstLine)) : null)
              ));
            }));
          };

          const renderRowCard = (row, index) => {
            if (!row || typeof row !== 'object') return null;
            const forest = buildChildTree(row.children, row.sessionId);
            const totalKids = forest.reduce((sum, node) => sum + 1 + countSubtree(node), 0);
            const isOpen = !collapsed[row.sessionId];
            const isActive = selected === row.sessionId;
            const pend = pendingSummary(row);
            const lines = rowPendingLines(row);
            const display = row.display || row.alias || row.title || row.sessionId;
            return h('div', { key: row.sessionId || 'row-' + index, className: 'stw-section' },
              h('div', { className: 'stw-card' + (isActive ? ' stw-card-active' : '') },
                row.pinned ? h('span', { className: 'stw-badge', style: { alignSelf: 'flex-start', color: 'var(--dsw-alias-brand-primary)' } },
                  h(StarIcon, { filled: true }), h('span', null, t('pinnedTag'))) : null,
                h('button', {
                  type: 'button', className: 'stw-card-main',
                  'aria-current': isActive ? 'true' : undefined,
                  onClick: () => selectSession(row.sessionId),
                },
                h('div', { className: 'stw-card-top' },
                  h('span', { className: 'stw-name' }, String(display)),
                  statusBadge(row.status)),
                h('div', { className: 'stw-code' }, String(row.sessionId)),
                row.alias && row.title ? h('div', { className: 'stw-chip' }, String(row.title)) : null,
                h('div', { className: 'stw-row' },
                  modelLabelOf(row) ? h('span', { className: 'stw-chip' }, t('model') + ': ' + modelLabelOf(row)) : null,
                  row.updatedAt !== null && row.updatedAt !== undefined ? h('span', { className: 'stw-chip' }, formatTime(row.updatedAt)) : null),
                pend.length > 0 ? h('div', { className: 'stw-pending' }, pend.join(' · ')) : null,
                lines.map((line, i) => h('div', { key: 'pl-' + i, className: 'stw-chip' }, line)),
                row.outlineFirstLine ? h('div', { className: 'stw-chip' }, t('colOutline') + ': ' + String(row.outlineFirstLine)) : null),
              totalKids > 0 ? h('button', {
                type: 'button', className: 'stw-btn', 'aria-expanded': isOpen ? 'true' : 'false',
                onClick: () => setCollapsed((prev) => ({ ...prev, [row.sessionId]: isOpen })),
              }, (isOpen ? '▾ ' : '▸ ') + (isOpen ? t('collapse') : t('expand')) + ' · ' + fmt(t('childrenCount'), { n: totalKids })) : null),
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

          const renderShares = () => h('div', { className: 'stw-section' },
            h('div', { className: 'stw-strong' }, t('shareList')),
            shares.length === 0 ? h('div', { className: 'stw-hint' }, t('shareNone')) : shares.map((share) => {
              if (!share || typeof share !== 'object') return null;
              const mode = share.sessionMode === 'write' ? t('shareModeShortWrite') : t('shareModeShortView');
              return h('div', { key: share.shareId || share.link, className: 'stw-share-item' },
                h('div', { className: 'stw-row' },
                  h('span', { className: 'stw-badge' }, mode),
                  h('span', { className: 'stw-code' }, String(share.shareId || ''))),
                share.link ? h('a', { className: 'stw-link', href: share.link, target: '_blank', rel: 'noreferrer' }, share.link) : null,
                h('div', { className: 'stw-row' },
                  share.link ? h('button', { type: 'button', className: 'stw-btn', disabled: busy, onClick: () => { void loadQr(share.link); } }, t('shareShowQr')) : null,
                  h('button', {
                    type: 'button', className: 'stw-btn stw-btn-danger', disabled: busy,
                    onClick: () => setPendingAction({ kind: 'shareStop', shareId: share.shareId, link: share.link || '' }),
                  }, t('shareStop'))),
                qr && qr.link === share.link && isSafeQrSvg(qr.svg)
                  ? h('div', { className: 'stw-qr', role: 'img', 'aria-label': t('scanTitle'), dangerouslySetInnerHTML: { __html: qr.svg } })
                  : null);
            }));

          const renderShareResult = () => {
            if (!shareResult) return null;
            const caps = shareResult.capabilities;
            const capsFailed = Boolean(caps && caps.ok === false);
            const warnings = Array.isArray(shareResult.warnings) ? shareResult.warnings : [];
            const badLink = !shareResult.link;
            return h('div', { className: 'stw-block' + (capsFailed || warnings.length > 0 || badLink ? ' stw-block-warn' : '') },
              h('div', { className: 'stw-strong' }, t('shareCreated')),
              badLink
                ? h('div', { className: 'stw-notice stw-notice-warn' }, t('shareNoLink'))
                : h('a', { className: 'stw-link', href: shareResult.link, target: '_blank', rel: 'noreferrer' }, shareResult.link),
              h('div', { className: 'stw-chip' }, t('shareMode') + '：' + (shareResult.mode === 'write' ? t('shareModeShortWrite') : t('shareModeShortView'))),
              h('div', { className: 'stw-chip' }, t('shareTtl') + '：' + String(shareResult.ttlMinutes) + ' ' + t('minutesUnit')),
              capsFailed ? h('div', { className: 'stw-notice stw-notice-error', role: 'alert' },
                t('shareCapFail') + (caps.error ? errorMessage(caps.error) : (caps.plugin || ''))) : null,
              warnings.length > 0 ? h('div', { className: 'stw-notice stw-notice-warn', role: 'alert' },
                h('div', null, t('shareWarnTitle')),
                h('ul', { className: 'stw-share-warn' }, warnings.map((item, i) => h('li', { key: 'w-' + i }, String(item))))) : null,
              shareQrSvg
                ? h('div', { className: 'stw-qr', role: 'img', 'aria-label': t('scanTitle'), dangerouslySetInnerHTML: { __html: shareQrSvg } })
                : (!badLink ? h('div', { className: 'stw-row' },
                  h('button', { type: 'button', className: 'stw-btn', disabled: busy, onClick: () => { void loadQr(shareLink); } }, t('shareShowQr')),
                  h('span', { className: 'stw-hint' }, t('qrMissing'))) : null),
              h('div', { className: 'stw-hint' }, t('shareLinkNote')));
          };

          // ───────────── 渲染：详情 ─────────────

          const renderTurn = (turn, ti) => {
            const roleLabel = (kind) => {
              if (kind === 'user') return t('roleUser');
              if (kind === 'assistant') return t('roleAssistant');
              if (kind === 'tool') return t('roleTool');
              return '';
            };
            return h('div', { key: 'turn-' + ti + '-' + (turn.turn === null ? 'raw' : turn.turn), className: 'stw-turn' },
              turn.turn === null ? h('div', { className: 'stw-turn-head' }, t('plainText')) : h('div', { className: 'stw-turn-head' }, fmt(t('turnTitle'), { n: turn.turn })),
              turn.blocks.map((block, bi) => {
                if (block.kind === 'user' || block.kind === 'assistant') {
                  return h('div', { key: 'b-' + bi, className: 'stw-msg stw-msg-' + block.kind },
                    h('div', { className: 'stw-msg-who' }, (block.kind === 'user' ? '👤 ' : '🐳 ') + roleLabel(block.kind)),
                    h('div', { className: 'stw-msg-body' }, block.text));
                }
                if (block.kind === 'tool') {
                  return h('div', { key: 'b-' + bi, className: 'stw-msg stw-msg-tool' },
                    h('div', { className: 'stw-msg-who' }, '🔧 ' + roleLabel('tool')),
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
            const canOpen = canOpenSession && row && row.sessionId;
            const detailIsForSelected = Boolean(detail && detail.sessionId === selected);
            const outline = detailIsForSelected && detail.outline ? detail.outline : null;
            const outlineMeta = outline
              ? 'v' + (outline.revision !== undefined ? outline.revision : '?') + ' · ' + formatIsoTime(outline.generatedAt) + (outline.generatedBy ? ' · ' + String(outline.generatedBy) : '')
              : t('outlineEmpty');
            return h('div', { className: 'stw-section' },
              h('div', { className: 'stw-row' },
                h('button', { type: 'button', className: 'stw-btn stw-back', onClick: backToList }, t('back')),
                h('button', { type: 'button', className: 'stw-btn', disabled: busy || refreshing, onClick: () => { void refresh(); } }, t('refresh')),
                h('span', { className: 'stw-space' })),
              row ? h('div', { className: 'stw-block' },
                h('div', { className: 'stw-row' },
                  h('span', { className: 'stw-section-title', style: { flex: '1 1 180px' } }, String(display)),
                  row.status ? statusBadge(row.status) : null,
                  isSteward ? h('span', { className: 'stw-badge', style: { color: 'var(--dsw-alias-brand-primary)' } }, t('stewardBadge')) : null),
                h('div', { className: 'stw-code' }, String(row.sessionId)),
                modelLabelOf(row) ? h('div', { className: 'stw-chip' }, t('model') + '：' + modelLabelOf(row)) : null,
                row.cwd ? h('div', { className: 'stw-code' }, String(row.cwd)) : null,
                row.updatedAt !== null && row.updatedAt !== undefined ? h('div', { className: 'stw-chip' }, t('colTime') + '：' + formatTime(row.updatedAt)) : null,
                h('div', { className: 'stw-row' },
                  h('button', {
                    type: 'button', className: 'stw-btn',
                    disabled: busy || !canOpen,
                    title: canOpen ? undefined : t('openUnavailable'),
                    onClick: () => { if (!canOpen) { setNotice({ tone: 'warn', text: t('openUnavailable') }); return; } if (!openSession(selected)) setNotice({ tone: 'warn', text: t('openUnavailable') }); },
                  }, t('open')),
                  selectedIsTop ? h('button', { type: 'button', className: 'stw-btn', disabled: busy, onClick: () => { void togglePin(row); } }, row.pinned ? t('unpin') : t('pin')) : null,
                  selectedIsTop && !renaming ? h('button', { type: 'button', className: 'stw-btn', disabled: busy, onClick: () => { setRenameDraft(row.alias || ''); setRenaming(true); } }, t('rename')) : null,
                  selectedIsTop ? h('button', { type: 'button', className: 'stw-btn stw-btn-danger', disabled: busy, onClick: () => setPendingAction({ kind: 'unwatch', sessionId: row.sessionId, display: String(display) }) }, t('unwatch')) : null,
                  h('button', {
                    type: 'button', className: 'stw-btn' + (isSteward ? '' : ' stw-btn-primary'), disabled: busy,
                    onClick: () => setPendingAction({ kind: 'adopt', sessionId: row.sessionId, clear: isSteward, display: String(display) }),
                  }, isSteward ? t('adoptCancel') : t('adopt'))),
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
                    h('button', { type: 'button', className: 'stw-btn', disabled: busy, onClick: () => { setRenaming(false); setRenameDraft(''); } }, t('cancel')))) : null) : null,
              detailError !== null ? h('div', { className: 'stw-notice stw-notice-error', role: 'alert' },
                h('div', null, t('detailLoadFail') + String(detailError)),
                h('div', { className: 'stw-row', style: { marginTop: '6px' } },
                  h('button', { type: 'button', className: 'stw-btn', onClick: retryDetail }, t('retry')))) : null,
              detailLoading && !detailIsForSelected ? h('div', { className: 'stw-note', role: 'status' }, t('loadingDetail')) : null,
              detailIsForSelected ? h('div', { className: 'stw-block' },
                h('div', { className: 'stw-row' },
                  h('span', { className: 'stw-section-title', style: { flex: '1 1 160px' } }, t('detail')),
                  detailLoading ? h('span', { className: 'stw-chip', role: 'status' }, t('refreshing')) : null),
                h('div', { className: 'stw-chip' },
                  totalTurns !== null
                    ? t('turnsShown').replace('{shown}', String(shownTurns)).replace('{total}', String(totalTurns))
                    : t('turnsShownUnknown').replace('{shown}', String(shownTurns))),
                detail.truncated ? h('div', { className: 'stw-notice stw-notice-warn' }, t('truncated')) : null,
                h('label', { className: 'stw-check' },
                  h('input', { type: 'checkbox', checked: showTools, onChange: toggleTools }),
                  h('span', null, t('showTools'))),
                parsedTurns.length === 0
                  ? h('div', { className: 'stw-hint' }, t('noTurns'))
                  : parsedTurns.map(renderTurn),
                hasMoreTurns ? h('div', { className: 'stw-row' },
                  h('button', { type: 'button', className: 'stw-btn', disabled: detailLoading, onClick: loadMoreTurns }, t('loadMore')),
                  detailTurns >= MAX_TURNS || detailTurns + TURN_STEP > MAX_TURNS ? h('span', { className: 'stw-chip' }, t('turnsMax')) : null) : null,
                detailTurns >= MAX_TURNS ? h('div', { className: 'stw-chip' }, t('turnsMax')) : null) : (detailLoading ? null : null),
              h('div', { className: 'stw-section' }, renderAttention()),
              h('div', { className: 'stw-block' },
                h('div', { className: 'stw-section-title' }, t('outlineTitle')),
                h('div', { className: 'stw-chip' }, outlineMeta),
                outlineDirty ? h('div', { className: 'stw-chip', style: { color: 'var(--dsw-alias-state-warn-primary)' } }, '● ' + t('outlineDirty')) : null,
                h('textarea', {
                  className: 'stw-textarea', rows: 8, value: outlineDraftText, placeholder: t('outlineEmpty'), 'aria-label': t('outlineTitle'),
                  style: { minHeight: '140px' },
                  onChange: (event) => editOutline(event && event.target ? String(event.target.value) : ''),
                }),
                h('div', { className: 'stw-row' },
                  h('button', { type: 'button', className: 'stw-btn', disabled: busy || outlineDrafting || outlineSaving, onClick: () => { void draftOutline(); } }, outlineDrafting ? t('outlineDrafting') : t('outlineDraft')),
                  h('button', {
                    type: 'button', className: 'stw-btn stw-btn-primary',
                    disabled: busy || outlineSaving || outlineDrafting || outlineDraftText.trim() === '',
                    onClick: () => { void saveOutline(); },
                  }, outlineSaving ? t('outlineSaving') : t('outlineSave')))),
              h('div', { className: 'stw-block' },
                h('div', { className: 'stw-section-title' }, t('askTitle')),
                h('textarea', {
                  className: 'stw-textarea', rows: 3, value: askText, placeholder: t('askPlaceholder'), 'aria-label': t('askTitle'),
                  onChange: (event) => setAskText(event && event.target ? String(event.target.value) : ''),
                }),
                h('div', { className: 'stw-field' },
                  h('select', {
                    className: 'stw-select', value: askMode, 'aria-label': t('askTitle'),
                    onChange: (event) => setAskMode(event && event.target && event.target.value === 'steer' ? 'steer' : 'queue'),
                  },
                  h('option', { value: 'queue' }, t('askQueue')),
                  h('option', { value: 'steer' }, t('askSteer'))),
                  h('div', { className: 'stw-hint' }, askMode === 'steer' ? t('askSteerHint') : t('askQueueHint'))),
                h('div', { className: 'stw-row' },
                  h('button', {
                    type: 'button', className: 'stw-btn stw-btn-primary',
                    disabled: busy || askText.trim() === '',
                    onClick: () => { void sendAsk(); },
                  }, busy ? t('askSending') : t('askSend')))),
              h('div', { className: 'stw-block' },
                h('div', { className: 'stw-section-title' }, t('model')),
                catalogError !== null ? h('div', { className: 'stw-notice stw-notice-error', role: 'alert' }, t('modelCatalogFail') + String(catalogError)) : null,
                catalog === null && catalogError === null ? h('div', { className: 'stw-hint' }, t('loading')) : null,
                catalog !== null && modelOptions.length === 0 ? h('div', { className: 'stw-hint' }, t('modelCatalogEmpty')) : null,
                modelOptions.length > 0 ? h('div', { className: 'stw-field' },
                  h('select', {
                    className: 'stw-select', value: targetModel, 'aria-label': t('modelPick'),
                    disabled: busy || modelOptions.length === 0,
                    onChange: (event) => setTargetModel(event && event.target ? String(event.target.value) : ''),
                  },
                  h('option', { value: '' }, t('modelPick')),
                  modelOptions.map((option) => h('option', { key: option.value, value: option.value }, option.label)))) : null,
                h('div', { className: 'stw-row' },
                  h('button', {
                    type: 'button', className: 'stw-btn stw-btn-primary', disabled: busy || targetModel === '',
                    onClick: () => {
                      const hit = modelOptions.find((option) => option.value === targetModel);
                      if (!hit) return;
                      setPendingAction({ kind: 'model', sessionId: selected, provider: hit.provider, model: hit.model, display: String(display) });
                    },
                  }, t('modelSet'))),
                h('div', { className: 'stw-hint' }, t('modelGlobalWarn'))));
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
              lines.push(t('modelGlobalWarn'));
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
            } else if (action.kind === 'unwatch') {
              lines.push(fmt(t('confirmUnwatch'), { id: action.display || action.sessionId }));
              if (action.display) lines.push(String(action.sessionId));
            }
            return h('div', { className: 'stw-overlay' },
              h('div', { className: 'stw-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
                h('div', { className: 'stw-dialog-title' }, title),
                lines.map((line, i) => h('div', { key: 'dl-' + i, className: 'stw-note', style: { background: 'transparent', padding: '0', border: '0' } }, line)),
                h('div', { className: 'stw-row' },
                  h('button', { type: 'button', className: 'stw-btn' + (action.kind === 'shareStop' ? ' stw-btn-danger' : ' stw-btn-primary'), disabled: busy, onClick: confirmPending },
                    action.kind === 'shareStop' ? t('stopConfirm') : (action.kind === 'share' ? t('shareConfirm') : (action.kind === 'card' ? t('cardRun') : t('confirm')))),
                  h('button', { type: 'button', className: 'stw-btn', disabled: busy, onClick: close }, t('cancel')))));
          };

          const renderShareOptionsDialog = () => {
            if (!shareOptionsOpen) return null;
            const ttlValue = shareDraft.ttl;
            const mode = shareDraft.mode === 'write' ? 'write' : 'view';
            return h('div', { className: 'stw-overlay' },
              h('div', { className: 'stw-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-label': t('shareOptionsTitle') },
                h('div', { className: 'stw-dialog-title' }, t('shareOptionsTitle')),
                h('div', { className: 'stw-field' },
                  h('div', { className: 'stw-strong' }, t('shareMode')),
                  h('label', { className: 'stw-check' },
                    h('input', { type: 'radio', name: 'stw-share-mode', checked: mode === 'view', onChange: () => setShareDraft((prev) => ({ ...prev, mode: 'view' })) }),
                    h('span', null, t('shareModeView'))),
                  h('label', { className: 'stw-check' },
                    h('input', { type: 'radio', name: 'stw-share-mode', checked: mode === 'write', onChange: () => setShareDraft((prev) => ({ ...prev, mode: 'write' })) }),
                    h('span', null, t('shareModeWrite'))),
                  h('div', { className: 'stw-hint' }, mode === 'write' ? t('shareModeWriteHint') : t('shareModeViewHint'))),
                h('div', { className: 'stw-field' },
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
                  h('option', { value: 'custom' }, t('ttlCustom')))),
                ttlValue === 'custom' ? h('div', { className: 'stw-field' },
                  h('input', {
                    className: 'stw-input', type: 'text', inputMode: 'numeric', value: shareDraft.customTtl,
                    placeholder: t('shareCustomMinutes'), 'aria-label': t('shareCustomMinutes'),
                    onChange: (event) => { setShareFormError(null); setShareDraft((prev) => ({ ...prev, customTtl: event && event.target ? String(event.target.value) : '' })); },
                  })) : null,
                shareFormError !== null ? h('div', { className: 'stw-notice stw-notice-error', role: 'alert' }, String(shareFormError)) : null,
                h('div', { className: 'stw-hint' }, t('shareLinkNote')),
                h('div', { className: 'stw-row' },
                  h('button', { type: 'button', className: 'stw-btn stw-btn-primary', onClick: submitShareOptions }, t('shareConfirm')),
                  h('button', { type: 'button', className: 'stw-btn', onClick: () => setShareOptionsOpen(false) }, t('cancel')))));
          };

          // ───────────── 渲染：主结构 ─────────────

          const noticeView = notice ? h('div', {
            className: 'stw-notice stw-notice-' + (notice.tone || 'info'),
            role: notice.tone === 'error' ? 'alert' : 'status',
          }, String(notice.text)) : null;

          const pickPool = suggestions.length > 0 ? suggestions : suggestPool;

          return h(React.Fragment, null,
            h('style', { dangerouslySetInnerHTML: { __html: CSS } }),
            h('div', { className: 'stw-page' },
              h('div', { className: 'stw-header-area' },
                h('div', { className: 'stw-row', style: { alignItems: 'flex-start' } },
                  h('div', { className: 'stw-grow' },
                    h('h2', { className: 'stw-title', style: { margin: '0' } }, t('title')),
                    h('div', { className: 'stw-sub' }, t('subtitle'))),
                  h('button', { type: 'button', className: 'stw-btn', disabled: refreshing, onClick: () => { void refresh(); } }, refreshing ? t('refreshing') : t('refresh'))),
                h('div', { className: 'stw-row' },
                  h('span', { className: 'stw-chip', style: { flex: '1 1 100%' } },
                    stewardId ? t('stewardIs') + String(stewardName) : t('noSteward'))),
                h('div', { className: 'stw-row' },
                  h('button', { type: 'button', className: 'stw-btn', disabled: busy, onClick: () => { void renderOverview(); } }, t('image')),
                  h('button', { type: 'button', className: 'stw-btn stw-btn-primary', disabled: busy || !stewardId, onClick: openShareOptions }, t('shareCreate'))),
                snapshot === null ? null : renderShareResult(),
                snapshot === null ? null : renderSuggestions(),
                h('div', { className: 'stw-row' },
                  h('input', {
                    className: 'stw-input', type: 'text', style: { flex: '1 1 140px', width: 'auto' },
                    list: 'stw-session-options', value: addId, placeholder: t('manualPlaceholder'), 'aria-label': t('manualAddTitle'),
                    onChange: (event) => setAddId(event && event.target ? String(event.target.value) : ''),
                    onKeyDown: (event) => { if (event && event.key === 'Enter') { const raw = addId; void addWatch(raw, () => setAddId('')); } },
                  }),
                  h('button', { type: 'button', className: 'stw-btn', disabled: busy || addId.trim() === '', onClick: () => { const raw = addId; void addWatch(raw, () => setAddId('')); } }, t('addSession'))),
                h('datalist', { id: 'stw-session-options' },
                  (snapshot && Array.isArray(snapshot.suggestPool) ? snapshot.suggestPool : []).map((item) => h('option', { key: item.sessionId, value: item.sessionId }, String(item.title || item.sessionId)))),
                error !== null ? h('div', { className: 'stw-notice stw-notice-error', role: 'alert' },
                  (snapshot !== null ? t('refreshFailKeep') : t('loadFail') + '：') + String(error),
                  h('div', { className: 'stw-row', style: { marginTop: '6px' } },
                    h('button', { type: 'button', className: 'stw-btn', disabled: refreshing, onClick: () => { void refresh(); } }, t('retry')))) : null,
                noticeView),
              h('div', { className: 'stw-main' + (selected !== null ? ' stw-detail-open' : '') },
                h('div', { className: 'stw-list' },
                  snapshot === null && error === null ? h('div', { className: 'stw-note', role: 'status' }, t('loading')) : null,
                  snapshot !== null && rows.length === 0 ? h('div', { className: 'stw-note' }, t('empty')) : null,
                  snapshot !== null && rows.length > 0 && suggestions.length > 0 ? h('span', { className: 'stw-space' }) : null,
                  rows.map(renderRowCard),
                  snapshot !== null ? h('div', { className: 'stw-section', style: { marginTop: '8px' } }, renderShares()) : null),
                h('div', { className: 'stw-side' + (selected === null ? ' stw-side-empty' : '') },
                  selected !== null ? renderDetail() : h('div', { className: 'stw-note' }, t('sideHint')))),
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
          errorMessage, errorFromPayload, unwrapResult, findRowInSnapshot,
          flattenTree, questionKey, modelOptionsFromCatalog,
          call,
          setRuntimeCtx(ctx) { runtimeCtx = ctx; },
          PanelApp, SessionActions, StarIcon, PanelIcon, zh, en, CSS,
        };
      },
    };
  },
});
