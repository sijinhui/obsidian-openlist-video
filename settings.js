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
  let server = SERVER, mount = defaultRoot, root = plugin.sync.root, scanInput, tokenInput, picker;
  const binding = localBinding();
  const saved = binding?.origin === SERVER ? binding : null;
  let tokenId = saved?.tokenId || '';
  let directoryInput;
  const clearDirectory = () => directoryInput?.setValue('');
  new Setting(el).setName('OpenList 地址').setDesc('建议使用 HTTPS。地址和目录保存在插件配置中。').addText(
    (t) => t.setPlaceholder('https://media.example.com').setValue(server).onChange((v) => {
      if (server !== v) {
        tokenId = '';
        picker?.setValue('');
        if (tokenInput) tokenInput.value = '';
      }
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
  const tokenSetting = new Setting(el).setName('OpenList 令牌（Token）');
  if (temporary) {
    tokenSetting.setDesc('此设备无法确认安全存储可用，令牌只在本次插件运行期间有效。').addText((t) => {
      tokenInput = t.inputEl;
      tokenInput.type = 'password';
      tokenInput.autocomplete = 'off';
      tokenInput.spellcheck = false;
      t.setPlaceholder(temporarySession?.origin === SERVER ? '已连接，留空沿用' : '输入 Token');
    });
  } else if (secretStore?.isEncryptionAvailable?.()) {
    tokenSetting.setDesc('选择或新建只读令牌，不加 Bearer 前缀。更换地址后请重新选择。' +
      (sharing.enabled ? '当前已开启共享，令牌会以明文同步到仓库。' : ''))
      .addComponent((container) => {
        picker = new SecretComponent(plugin.app, container).setValue(tokenId)
          .onChange((value) => { tokenId = value || ''; });
        return picker;
      });
  } else {
    tokenSetting.setDesc('本机安全存储不可用，请检查 Obsidian 钥匙串。');
  }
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
        const selected = tokenId;
        const token = temporary
          ? tokenInput.value.trim() || storedSession(origin)?.token
          : selectedToken(selected);
        if (tokenInput) tokenInput.value = '';
        if (!temporary && !token) throw Error('请在钥匙串中选择或新建有效的 OpenList 令牌。');
        const session = await authenticate(origin, scope, token, new AbortController().signal);
        if (plugin.sync.active) throw Error('请先关闭同步窗口。');
        if (!temporary && (selected !== tokenId || token !== selectedToken(selected))) {
          throw Error('令牌已更改，请重新测试连接。');
        }
        const next = {
          server: origin,
          mount: base,
          root: scope,
          autoplay: plugin.settings.autoplay !== false,
          autoplayNext: plugin.settings.autoplayNext === true,
          autoCacheCovers: plugin.settings.autoCacheCovers !== false,
        };
        const previous = localBinding();
        if (!temporary) {
          const local = { origin, tokenId: selected };
          if (directory) Object.assign(local, { nfoRoot: scope, nfoDirectory: directory });
          saveBinding(local);
        }
        try {
          await plugin.saveData(next);
        } catch (error) {
          if (!temporary) saveBinding(previous);
          throw error;
        }
        // Cover fallbacks build URLs lazily. Stop using the previous connection's signatures.
        plugin.art.stopCaching();
        if (temporary) temporarySession = session;
        plugin.settings = next;
        SERVER = origin;
        defaultRoot = base;
        if (Platform.isDesktopApp) KEY = linkKey(origin);
        if (Platform.isDesktopApp) {
          try {
            await sharing.update();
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
  if (saved || temporarySession?.origin === SERVER) {
    buttons.addButton((b) =>
      b.setButtonText(temporary ? '清除临时令牌' : '解除令牌绑定').onClick(async () => {
        if (plugin.sync.active) return new Notice('请先关闭同步窗口。');
        if (Platform.isDesktopApp) {
          try {
            await sharing.disable();
          } catch {
            return new Notice('共享授权文件删除失败，令牌仍保持绑定。请检查写入权限。');
          }
        }
        if (temporary) temporarySession = undefined;
        else {
          try {
            saveBinding(null);
          } catch {
            tab.display();
            return new Notice('解除绑定失败，请检查本机钥匙串。');
          }
        }
        plugin.art.stopCaching();
        plugin.mobileMedia?.reset();
        plugin.art.refresh();
        tab.display();
        new Notice(temporary ? '已清除临时令牌。' : '已解除绑定。钥匙串中的独立令牌和已有播放签名仍保留。');
      })
    );
  }
  if (Platform.isDesktopApp) {
    new Setting(el).setName('通过 iCloud 共享播放授权')
      .setDesc('手机自动读取，无需再输入。令牌和签名会明文写入仓库，能读取仓库的人也能使用授权。关闭时删除共享文件。')
      .addToggle((t) => t.setValue(!!sharing.enabled).onChange(async (enabled) => {
        t.setDisabled(true);
        try {
          if (plugin.sync.active) throw Error('请先关闭同步窗口。');
          if (enabled) await sharing.publish();
          else await sharing.disable();
          tab.display();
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
