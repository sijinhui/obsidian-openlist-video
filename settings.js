function addConnectionSettings(tab, el) {
  const plugin = tab.plugin;
  let server = SERVER, mount = defaultRoot, root = plugin.sync.root, scanInput, tokenInput;
  const hasToken = !!storedSession(SERVER);
  new Setting(el).setName('OpenList 地址').setDesc('建议使用 HTTPS。地址和目录保存在插件配置中。').addText(
    (t) => t.setPlaceholder('https://media.example.com').setValue(server).onChange((v) => server = v),
  );
  new Setting(el).setName('挂载路径').setDesc('填写实际挂载的一级目录，例如 /media。').addText((t) =>
    t.setValue(mount).onChange((v) => {
      if (root === mount) {
        root = v;
        scanInput.setValue(v);
      }
      mount = v;
    })
  );
  new Setting(el).setName('扫描目录').setDesc('填写包含挂载路径的完整目录。缩小范围不影响范围外的笔记。')
    .addText((t) => {
      scanInput = t;
      t.setValue(root).onChange((v) => root = v);
    });
  new Setting(el).setName('OpenList 令牌（Token）').setDesc(
    '直接粘贴令牌，无需 Bearer 前缀。优先使用只读用户的令牌，仅存入本机安全存储。',
  ).addText((t) => {
    tokenInput = t.inputEl;
    tokenInput.type = 'password';
    tokenInput.autocomplete = 'off';
    tokenInput.spellcheck = false;
    t.setPlaceholder(hasToken ? '本机已保存，留空沿用' : '输入 Token');
  });
  const buttons = new Setting(el).setName('验证目录访问权限').setDesc(
    '验证成功后保存配置，不会启动同步或改动笔记。',
  );
  buttons.addButton((b) =>
    b.setButtonText('测试连接并保存').setCta().onClick(async () => {
      b.setDisabled(true);
      try {
        if (plugin.sync.active) throw Error('请先关闭同步窗口。');
        const origin = serverOrigin(server), base = mountRoot(mount), scope = normalRoot(root, base);
        if (!secretStore?.isEncryptionAvailable()) throw Error('本机安全存储不可用。');
        const token = tokenInput.value.trim() || storedSession(origin)?.token;
        tokenInput.value = '';
        const session = await authenticate(origin, scope, token, new AbortController().signal);
        if (plugin.sync.active) throw Error('请先关闭同步窗口。');
        const next = {
          server: origin,
          mount: base,
          root: scope,
          autoplay: plugin.settings.autoplay !== false,
        };
        secretStore.setSecret(AUTH_KEY, JSON.stringify(session));
        await plugin.saveData(next);
        plugin.settings = next;
        SERVER = origin;
        defaultRoot = base;
        KEY = linkKey(origin);
        plugin.art.refresh();
        new Notice('连接成功。已保存配置，请手动启动增量同步。');
        tab.display();
      } catch (e) {
        new Notice(/^[\u4e00-\u9fff]/.test(e.message) ? e.message : '请检查服务地址、令牌或网络。');
      } finally {
        b.setDisabled(false);
      }
    })
  );
  if (hasToken) {
    buttons.addButton((b) =>
      b.setButtonText('清除令牌').onClick(() => {
        if (plugin.sync.active) return new Notice('请先关闭同步窗口。');
        secretStore.deleteSecret(AUTH_KEY);
        tab.display();
        new Notice('已移除本机 API 令牌，已有文件签名仍可用于播放。');
      })
    );
  }
}
