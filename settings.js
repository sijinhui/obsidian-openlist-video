function addConnectionSettings(tab, el) {
  const plugin = tab.plugin;
  const sharing = plugin.sharing;
  if (plugin.mobileMedia?.shared) {
    new Setting(el).setName('已使用电脑共享的授权')
      .setDesc('令牌和播放签名来自仓库的插件目录。请在电脑上管理共享。')
      .addButton((b) => b.setButtonText('重新读取').onClick(async () => {
        await plugin.mobileMedia.refresh();
        plugin.art.refresh();
        tab.display();
      }));
    return;
  }
  const temporary = !Platform.isDesktopApp && !secretStore?.isEncryptionAvailable?.();
  let server = SERVER, mount = defaultRoot, root = plugin.sync.root, scanInput, tokenInput;
  const saved = storedSession(SERVER), hasToken = !!saved;
  let directoryInput;
  const clearDirectory = () => directoryInput?.setValue('');
  new Setting(el).setName('OpenList 地址').setDesc('建议使用 HTTPS。地址和目录保存在插件配置中。').addText(
    (t) => t.setPlaceholder('https://media.example.com').setValue(server).onChange((v) => {
      server = v;
      clearDirectory();
    }),
  );
  new Setting(el).setName('挂载路径').setDesc('填写实际挂载的一级目录，例如 /media。').addText((t) =>
    t.setValue(mount).onChange((v) => {
      clearDirectory();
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
      t.setValue(root).onChange((v) => {
        root = v;
        clearDirectory();
      });
    });
  if (Platform.isDesktopApp) new Setting(el).setName('本机 NFO 补读目录（可选）').setDesc(
    '填写与扫描目录对应的本机绝对路径。仅在 OpenList 读取 NFO 失败时补读同路径、同大小的文件。仅保存在本机，留空关闭。',
  ).addText((t) => {
    directoryInput = t;
    t.setPlaceholder('/Volumes/NAS/课程').setValue(saved?.nfoRoot === root ? saved.nfoDirectory || '' : '');
  });
  new Setting(el).setName('OpenList 令牌（Token）').setDesc(
    temporary
      ? '此设备无法确认安全存储可用，令牌只在本次插件运行期间有效。'
      : '直接粘贴令牌，无需 Bearer 前缀。优先使用只读用户的令牌，仅存入本机安全存储。',
  ).addText((t) => {
    tokenInput = t.inputEl;
    tokenInput.type = 'password';
    tokenInput.autocomplete = 'off';
    tokenInput.spellcheck = false;
    t.setPlaceholder(hasToken ? '已连接，留空沿用' : '输入 Token');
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
        const directory = directoryInput?.getValue().trim();
        if (directory && !require('path').isAbsolute(directory)) {
          throw Error('本机 NFO 补读目录需要填写绝对路径。');
        }
        if (!temporary && !secretStore?.isEncryptionAvailable?.()) throw Error('本机安全存储不可用。');
        const token = tokenInput.value.trim() || storedSession(origin)?.token;
        tokenInput.value = '';
        const session = await authenticate(origin, scope, token, new AbortController().signal);
        if (directory) {
          session.nfoRoot = scope;
          session.nfoDirectory = directory;
        }
        if (plugin.sync.active) throw Error('请先关闭同步窗口。');
        const next = {
          server: origin,
          mount: base,
          root: scope,
          autoplay: plugin.settings.autoplay !== false,
          autoplayNext: plugin.settings.autoplayNext === true,
        };
        if (temporary) temporarySession = session;
        else secretStore.setSecret(AUTH_KEY, JSON.stringify(session));
        await plugin.saveData(next);
        plugin.settings = next;
        SERVER = origin;
        defaultRoot = base;
        if (Platform.isDesktopApp) KEY = linkKey(origin);
        if (sharing.enabled && Platform.isDesktopApp) {
          try {
            await sharing.publish();
          } catch {
            new Notice('本机配置已保存，共享授权更新失败。请检查 iCloud 目录写入权限。');
          }
        }
        plugin.mobileMedia?.reset();
        plugin.art.refresh();
        new Notice(Platform.isDesktopApp ? '连接成功。已保存配置，请手动启动增量同步。' :
          '连接成功。返回视频笔记点「重试」或重新打开笔记即可播放。');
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
      b.setButtonText('清除令牌').onClick(async () => {
        if (plugin.sync.active) return new Notice('请先关闭同步窗口。');
        if (Platform.isDesktopApp && sharing.enabled) {
          try {
            await sharing.disable();
          } catch {
            return new Notice('共享授权文件删除失败，令牌尚未清除。请检查写入权限。');
          }
        }
        if (temporary) temporarySession = undefined;
        else if (secretStore.deleteSecret) secretStore.deleteSecret(AUTH_KEY);
        else secretStore.setSecret(AUTH_KEY, '');
        plugin.mobileMedia?.reset();
        plugin.art.refresh();
        tab.display();
        new Notice('已移除本机 API 令牌，已有文件签名仍可用于播放。');
      })
    );
  }
  if (Platform.isDesktopApp) {
    new Setting(el).setName('通过 iCloud 共享播放授权')
      .setDesc('在本仓库的插件目录明文保存令牌和签名。能读取仓库的人也能使用授权。关闭时删除共享文件。')
      .addToggle((t) => t.setValue(!!sharing.enabled).onChange(async (enabled) => {
        t.setDisabled(true);
        try {
          if (plugin.sync.active) throw Error('请先关闭同步窗口。');
          if (enabled) await sharing.publish();
          else await sharing.disable();
          new Notice(enabled ? '已写入共享授权，请等待 iCloud 同步。' : '已删除共享授权文件。');
        } catch (e) {
          t.setValue(!!sharing.enabled);
          new Notice(/^[\u4e00-\u9fff]/.test(e.message) ? e.message : '无法更新共享授权，请检查写入权限。');
        } finally {
          t.setDisabled(false);
        }
      }));
  }
}
