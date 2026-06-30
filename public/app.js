(function () {
  const $ = (selector) => document.querySelector(selector);

  function formatError(error) {
    return error && error.message ? error.message : '操作失败，请稍后重试。';
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function extensionLabel(name) {
    const match = String(name || '').match(/\.([^.]+)$/);
    if (!match) return 'FILE';
    return match[1].slice(0, 5).toUpperCase();
  }

  function fileExtension(name) {
    const match = String(name || '').toLowerCase().match(/\.([^.]+)$/);
    return match ? `.${match[1]}` : '';
  }

  function canPreviewFile(name) {
    return new Set([
      '.jpg',
      '.jpeg',
      '.png',
      '.gif',
      '.webp',
      '.svg',
      '.pdf',
      '.txt',
      '.md',
      '.markdown',
      '.csv',
      '.json',
      '.xml',
      '.html',
      '.htm',
      '.url'
    ]).has(fileExtension(name));
  }

  function formatSize(bytes) {
    if (!Number.isFinite(bytes)) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
  }

  function getDeviceId() {
    let deviceId = localStorage.getItem('local-receiver-device-id');
    if (!deviceId) {
      if (window.crypto && window.crypto.randomUUID) {
        deviceId = window.crypto.randomUUID();
      } else {
        deviceId = `device-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      }
      localStorage.setItem('local-receiver-device-id', deviceId);
    }
    return deviceId;
  }

  function getDeviceInitials(name) {
    const text = String(name || '').trim();
    if (!text) return '?';
    const ascii = text.match(/[a-zA-Z0-9]/g);
    if (ascii && ascii.length > 0) {
      return ascii.slice(0, 2).join('').toUpperCase();
    }
    return Array.from(text).slice(0, 2).join('');
  }

  function getMessageQueryFromUrl(url) {
    try {
      const parsed = new URL(url, window.location.origin);
      const code = parsed.searchParams.get('code');
      return code ? `?code=${encodeURIComponent(code)}` : '';
    } catch (error) {
      return window.location.search || '';
    }
  }

  async function requestJson(url, options) {
    const response = await fetch(url, options);
    const data = await response.json().catch(() => ({}));

    if (!response.ok || data.success === false) {
      throw new Error(data.message || `请求失败（${response.status}）`);
    }

    return data;
  }

  function renderMessages(container, messages, emptyText, emptyClass = 'empty-state') {
    if (!container) return;

    if (messages.length === 0) {
      container.innerHTML = `<div class="${emptyClass}">${escapeHtml(emptyText)}</div>`;
      return;
    }

    container.innerHTML = messages.map((message) => {
      const shortId = String(message.senderId || '').slice(-4).toUpperCase();
      return `
        <article class="message-item">
          <span class="message-avatar">${escapeHtml(getDeviceInitials(message.senderName))}</span>
          <div>
            <div class="message-author">
              ${escapeHtml(message.senderName)}
              <span>#${escapeHtml(shortId || '----')} · ${escapeHtml(message.createdAtText)}</span>
            </div>
            <div class="message-bubble">${escapeHtml(message.text)}</div>
          </div>
        </article>
      `;
    }).join('');
    container.scrollTop = container.scrollHeight;
  }

  function showToast(text) {
    const toast = $('#toast');
    if (!toast) return;
    toast.textContent = text;
    toast.hidden = false;
    window.clearTimeout(showToast.timer);
    showToast.timer = window.setTimeout(() => {
      toast.hidden = true;
    }, 2200);
  }

  async function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return;
    }

    const input = document.createElement('textarea');
    input.value = text;
    input.setAttribute('readonly', '');
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    document.body.appendChild(input);
    input.select();
    document.execCommand('copy');
    document.body.removeChild(input);
  }

  function initAdminPage() {
    const lanIp = $('#lanIp');
    const uploadUrl = $('#uploadUrl');
    const uploadDir = $('#uploadDir');
    const qrImage = $('#qrImage');
    const fileList = $('#fileList');
    const recordCount = $('#recordCount');
    const refreshBtn = $('#refreshBtn');
    const copyLinkBtn = $('#copyLinkBtn');
    const downloadQrBtn = $('#downloadQrBtn');
    const receiveMeter = $('#receiveMeter');
    const networkMode = $('#networkMode');
    const shareHint = $('#shareHint');
    const deviceCode = $('#deviceCode');
    const messageList = $('#messageList');
    const messageCount = $('#messageCount');
    const adminSenderName = $('#adminSenderName');
    const adminTextMessage = $('#adminTextMessage');
    const adminSendTextBtn = $('#adminSendTextBtn');
    const uploadDirInput = $('#uploadDirInput');
    const saveUploadDirBtn = $('#saveUploadDirBtn');
    const publicToggleBtn = $('#publicToggleBtn');
    const publicStateText = $('#publicStateText');
    const deviceSlugInput = $('#deviceSlugInput');
    const accessCodeInput = $('#accessCodeInput');
    const registryEndpointInput = $('#registryEndpointInput');
    const savePublicSettingsBtn = $('#savePublicSettingsBtn');
    const previewModal = $('#previewModal');
    const previewTitle = $('#previewTitle');
    const previewFrame = $('#previewFrame');
    const closePreviewBtn = $('#closePreviewBtn');

    if (!lanIp || !uploadUrl || !fileList) return;

    let currentQr = '';
    let messageQuery = window.location.search || '';
    let publicRunning = false;

    function publicSettingsPayload() {
      return {
        deviceSlug: deviceSlugInput ? deviceSlugInput.value.trim() : '',
        accessCode: accessCodeInput ? accessCodeInput.value.trim() : '',
        registryEndpoint: registryEndpointInput ? registryEndpointInput.value.trim() : '',
        deviceName: deviceSlugInput ? deviceSlugInput.value.trim() : ''
      };
    }

    function openPreview(fileName) {
      if (!previewModal || !previewFrame || !previewTitle) return;
      if (!canPreviewFile(fileName)) {
        showToast('该文件类型暂不支持预览，请到保存目录中打开。');
        return;
      }
      previewTitle.textContent = fileName;
      previewFrame.src = `/api/files/${encodeURIComponent(fileName)}/preview${messageQuery}`;
      previewModal.hidden = false;
    }

    function closePreview() {
      if (!previewModal || !previewFrame) return;
      previewFrame.src = 'about:blank';
      previewModal.hidden = true;
    }

    function renderPublicControl(publicControl) {
      if (!publicControl) return;

      publicRunning = Boolean(publicControl.running);

      if (deviceSlugInput && !deviceSlugInput.matches(':focus')) {
        deviceSlugInput.value = publicControl.deviceSlug || '';
      }
      if (accessCodeInput && !accessCodeInput.matches(':focus')) {
        accessCodeInput.value = publicControl.accessCode || '';
      }
      if (registryEndpointInput && !registryEndpointInput.matches(':focus')) {
        registryEndpointInput.value = publicControl.registryEndpoint || '';
      }

      if (publicStateText) {
        if (publicRunning) {
          publicStateText.textContent = publicControl.fixedEntryActive ? '固定入口运行中' : '临时公网运行中';
        } else {
          publicStateText.textContent = publicControl.cloudflaredBundled ? '未启动' : '未检测到 cloudflared';
        }
      }

      if (publicControl.warning) {
        showToast(publicControl.warning);
      }

      if (publicToggleBtn) {
        publicToggleBtn.textContent = publicRunning ? '关闭公网入口' : '启动公网入口';
        publicToggleBtn.classList.toggle('danger', publicRunning);
      }

      if (deviceCode) {
        deviceCode.textContent = publicControl.deviceSlug ? `#${publicControl.deviceSlug}` : `#${publicControl.accessCode || '3456'}`;
      }
      if (publicControl.deviceName && $('#deviceName')) {
        $('#deviceName').textContent = publicControl.deviceName;
      }
    }

    async function loadStatus() {
      try {
        const status = await requestJson('/api/status');
        const isPublic = status.uploadUrl && !status.uploadUrl.includes(status.localUploadUrl || 'localhost');

        lanIp.textContent = `${status.lanIp}:${status.port}`;
        uploadUrl.value = status.uploadUrl;
        messageQuery = getMessageQueryFromUrl(status.uploadUrl);
        uploadDir.textContent = status.uploadDir;
        if (uploadDirInput && !uploadDirInput.matches(':focus')) {
          uploadDirInput.value = status.uploadDir;
        }
        renderPublicControl(status.publicControl);
        networkMode.textContent = isPublic ? '外网入口' : '本地网络';
        shareHint.textContent = isPublic
          ? (status.publicControl && status.publicControl.fixedEntryActive
              ? '这是固定入口链接。建议保留接收码，只发给需要上传资料的人。'
              : '这是临时公网/穿透链接。固定入口未生效时，请检查 Worker 注册是否成功。')
          : '当前是本地网络链接。需要发给外地客户时，请配置 Cloudflare Tunnel、ngrok 或公网域名。';
        loadMessages();
      } catch (error) {
        lanIp.textContent = '读取失败';
        uploadUrl.value = formatError(error);
      }
    }

    async function loadQrCode() {
      try {
        const data = await requestJson('/api/qrcode');
        currentQr = data.qrcode;
        qrImage.src = data.qrcode;
        qrImage.alt = `上传地址二维码：${data.url}`;
      } catch (error) {
        qrImage.alt = formatError(error);
      }
    }

    async function loadFiles() {
      try {
        const data = await requestJson('/api/files');
        const files = data.files || [];
        recordCount.textContent = `${files.length} 个文件`;
        receiveMeter.style.width = `${Math.min(100, files.length * 8)}%`;

        if (files.length === 0) {
          fileList.innerHTML = '<div class="empty-state">等待接收文件</div>';
          return;
        }

        fileList.innerHTML = files.map((file) => `
          <article class="file-item" data-file-name="${escapeHtml(file.name)}">
            <button class="file-preview" type="button" data-action="preview" title="预览 ${escapeHtml(file.name)}">
              <span class="file-icon">${escapeHtml(extensionLabel(file.name))}</span>
            </button>
            <button class="file-detail" type="button" data-action="preview" title="预览 ${escapeHtml(file.name)}">
              <span class="file-name">${escapeHtml(file.name)}</span>
              <div class="file-meta">${escapeHtml(file.sizeText)}</div>
            </button>
            <time class="file-time">${escapeHtml(file.uploadedAtText)}</time>
            <button class="file-delete" type="button" data-action="delete" title="删除 ${escapeHtml(file.name)}">删除</button>
          </article>
        `).join('');
      } catch (error) {
        fileList.innerHTML = `<div class="empty-state">${escapeHtml(formatError(error))}</div>`;
      }
    }

    fileList.addEventListener('click', async (event) => {
      const actionButton = event.target.closest('[data-action]');
      if (!actionButton) return;

      const item = actionButton.closest('.file-item');
      const fileName = item ? item.dataset.fileName : '';
      if (!fileName) return;

      if (actionButton.dataset.action === 'preview') {
        openPreview(fileName);
        return;
      }

      if (actionButton.dataset.action === 'delete') {
        if (actionButton.dataset.confirm !== 'true') {
          actionButton.dataset.confirm = 'true';
          actionButton.textContent = '确认删除';
          actionButton.classList.add('confirming');
          showToast('请再次点击“确认删除”');
          window.setTimeout(() => {
            if (actionButton.dataset.confirm === 'true') {
              actionButton.dataset.confirm = '';
              actionButton.textContent = '删除';
              actionButton.classList.remove('confirming');
            }
          }, 3000);
          return;
        }

        actionButton.disabled = true;
        actionButton.textContent = '删除中...';
        try {
          await requestJson(`/api/files/${encodeURIComponent(fileName)}${messageQuery}`, {
            method: 'DELETE'
          });
          showToast('文件已删除');
          await loadFiles();
        } catch (error) {
          showToast(formatError(error));
          actionButton.disabled = false;
          actionButton.dataset.confirm = '';
          actionButton.textContent = '删除';
          actionButton.classList.remove('confirming');
        }
      }
    });

    if (closePreviewBtn) {
      closePreviewBtn.addEventListener('click', closePreview);
    }

    if (previewModal) {
      previewModal.addEventListener('click', (event) => {
        if (event.target === previewModal) closePreview();
      });
    }

    async function loadMessages() {
      if (!messageList || !messageCount) return;

      try {
        const data = await requestJson(`/api/messages${messageQuery}`);
        const messages = data.messages || [];
        messageCount.textContent = `${messages.length} 条消息`;
        renderMessages(messageList, messages, '等待接收文本消息');
      } catch (error) {
        messageList.innerHTML = `<div class="empty-state">${escapeHtml(formatError(error))}</div>`;
      }
    }

    if (adminSenderName) {
      const savedName = localStorage.getItem('local-receiver-admin-name');
      adminSenderName.value = savedName || '电脑端';
      adminSenderName.addEventListener('input', () => {
        localStorage.setItem('local-receiver-admin-name', adminSenderName.value.trim());
      });
    }

    if (adminSendTextBtn && adminTextMessage && adminSenderName) {
      adminSendTextBtn.addEventListener('click', async () => {
        const text = adminTextMessage.value.trim();
        const senderName = adminSenderName.value.trim() || '电脑端';

        if (!text) {
          showToast('请输入要发送的文本消息');
          return;
        }

        adminSendTextBtn.disabled = true;

        try {
          await requestJson(`/api/messages${messageQuery}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              senderId: 'desktop-admin',
              senderName,
              text
            })
          });
          localStorage.setItem('local-receiver-admin-name', senderName);
          adminTextMessage.value = '';
          showToast('消息已发送');
          loadMessages();
        } catch (error) {
          showToast(formatError(error));
        } finally {
          adminSendTextBtn.disabled = false;
        }
      });
    }

    if (saveUploadDirBtn && uploadDirInput) {
      saveUploadDirBtn.addEventListener('click', async () => {
        const nextDir = uploadDirInput.value.trim();
        if (!nextDir) {
          showToast('请输入保存目录路径');
          return;
        }

        saveUploadDirBtn.disabled = true;

        try {
          const data = await requestJson('/api/settings/upload-dir', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              uploadDir: nextDir
            })
          });

          uploadDir.textContent = data.uploadDir;
          uploadDirInput.value = data.uploadDir;
          showToast('保存目录已更新');
          loadFiles();
        } catch (error) {
          showToast(formatError(error));
        } finally {
          saveUploadDirBtn.disabled = false;
        }
      });
    }

    if (savePublicSettingsBtn) {
      savePublicSettingsBtn.addEventListener('click', async () => {
        savePublicSettingsBtn.disabled = true;
        try {
          const data = await requestJson('/api/settings/public', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json'
            },
            body: JSON.stringify(publicSettingsPayload())
          });
          renderPublicControl(data.publicControl);
          showToast('入口配置已保存');
          await loadStatus();
          await loadQrCode();
        } catch (error) {
          showToast(formatError(error));
        } finally {
          savePublicSettingsBtn.disabled = false;
        }
      });
    }

    if (publicToggleBtn) {
      publicToggleBtn.addEventListener('click', async () => {
        const wasRunning = publicRunning;
        publicToggleBtn.disabled = true;
        publicToggleBtn.textContent = wasRunning ? '正在关闭...' : '正在启动...';

        try {
          const url = wasRunning ? '/api/public/stop' : '/api/public/start';
          const data = await requestJson(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json'
            },
            body: wasRunning ? '{}' : JSON.stringify(publicSettingsPayload())
          });
          renderPublicControl(data.publicControl);
          showToast(wasRunning ? '公网入口已关闭' : '公网入口已启动');
          await loadStatus();
          await loadQrCode();
        } catch (error) {
          showToast(formatError(error));
          await loadStatus();
        } finally {
          publicToggleBtn.disabled = false;
        }
      });
    }

    refreshBtn.addEventListener('click', () => {
      loadFiles();
      loadMessages();
    });

    copyLinkBtn.addEventListener('click', async () => {
      try {
        await copyText(uploadUrl.value);
        showToast('上传链接已复制');
      } catch (error) {
        showToast('复制失败，请手动选择链接');
      }
    });

    downloadQrBtn.addEventListener('click', () => {
      if (!currentQr) {
        showToast('二维码还没有加载完成');
        return;
      }
      const link = document.createElement('a');
      link.href = currentQr;
      link.download = 'upload-qrcode.png';
      link.click();
    });

    loadStatus();
    loadQrCode();
    loadFiles();
    window.setInterval(loadFiles, 5000);
    window.setInterval(loadMessages, 2500);
  }

  function initUploadPage() {
    const fileInput = $('#fileInput');
    const fileSummary = $('#fileSummary');
    const uploadBtn = $('#uploadBtn');
    const progressBar = $('#progressBar');
    const progressText = $('#progressText');
    const messageBox = $('#messageBox');
    const resultBox = $('#resultBox');
    const resultList = $('#resultList');
    const selectedList = $('#selectedList');
    const senderNameInput = $('#senderName');
    const textMessageInput = $('#textMessage');
    const sendTextBtn = $('#sendTextBtn');
    const textMessageBox = $('#textMessageBox');
    const mobileMessageList = $('#mobileMessageList');
    const mobileMessageCount = $('#mobileMessageCount');

    if (!fileInput || !uploadBtn) return;

    const deviceId = getDeviceId();

    if (senderNameInput) {
      const savedName = localStorage.getItem('local-receiver-device-name');
      senderNameInput.value = savedName || `设备 ${deviceId.slice(-4).toUpperCase()}`;
      senderNameInput.addEventListener('input', () => {
        localStorage.setItem('local-receiver-device-name', senderNameInput.value.trim());
      });
    }

    function selectedFiles() {
      return Array.from(fileInput.files || []);
    }

    function setMessage(type, text) {
      messageBox.hidden = false;
      messageBox.className = `message-box ${type}`;
      messageBox.textContent = text;
    }

    function setTextMessage(type, text) {
      if (!textMessageBox) return;
      textMessageBox.hidden = false;
      textMessageBox.className = `message-box ${type}`;
      textMessageBox.textContent = text;
    }

    function clearTextMessage() {
      if (!textMessageBox) return;
      textMessageBox.hidden = true;
      textMessageBox.textContent = '';
      textMessageBox.className = 'message-box';
    }

    function clearMessage() {
      messageBox.hidden = true;
      messageBox.textContent = '';
      messageBox.className = 'message-box';
    }

    function setProgress(percent, text) {
      progressBar.style.width = `${Math.max(0, Math.min(100, percent))}%`;
      progressText.textContent = text;
    }

    async function loadMobileMessages() {
      if (!mobileMessageList || !mobileMessageCount) return;

      try {
        const data = await requestJson(`/api/messages${window.location.search || ''}`);
        const messages = data.messages || [];
        mobileMessageCount.textContent = `${messages.length} 条`;
        renderMessages(mobileMessageList, messages, '暂无消息', 'mobile-empty');
      } catch (error) {
        mobileMessageList.innerHTML = `<div class="mobile-empty">${escapeHtml(formatError(error))}</div>`;
      }
    }

    function renderSelectedFiles(files) {
      if (!selectedList) return;

      if (files.length === 0) {
        selectedList.hidden = true;
        selectedList.innerHTML = '';
        return;
      }

      selectedList.hidden = false;
      selectedList.innerHTML = files.map((file) => `
        <div class="selected-file">
          <span class="file-icon">${escapeHtml(extensionLabel(file.name))}</span>
          <div>
            <strong>${escapeHtml(file.name)}</strong>
            <span>${escapeHtml(formatSize(file.size))}</span>
          </div>
        </div>
      `).join('');
    }

    fileInput.addEventListener('change', () => {
      const files = selectedFiles();
      clearMessage();
      resultBox.hidden = true;
      resultList.innerHTML = '';
      setProgress(0, files.length ? '已选择文件，准备发送' : '等待选择文件');
      renderSelectedFiles(files);

      if (files.length === 0) {
        fileSummary.textContent = '支持任意格式，可一次选择多个';
        return;
      }

      fileSummary.textContent = `${files.length} 个文件，合计 ${formatSize(files.reduce((sum, file) => sum + file.size, 0))}`;
    });

    if (sendTextBtn && textMessageInput && senderNameInput) {
      sendTextBtn.addEventListener('click', async () => {
        const text = textMessageInput.value.trim();
        const senderName = senderNameInput.value.trim() || `设备 ${deviceId.slice(-4).toUpperCase()}`;

        clearTextMessage();

        if (!text) {
          setTextMessage('error', '请先输入要发送的文本消息。');
          return;
        }

        sendTextBtn.disabled = true;

        try {
          await requestJson(`/api/messages${window.location.search || ''}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              senderId: deviceId,
              senderName,
              text
            })
          });

          localStorage.setItem('local-receiver-device-name', senderName);
          textMessageInput.value = '';
          setTextMessage('success', '文本消息已发送到电脑。');
          loadMobileMessages();
        } catch (error) {
          setTextMessage('error', formatError(error));
        } finally {
          sendTextBtn.disabled = false;
        }
      });
    }

    loadMobileMessages();
    window.setInterval(loadMobileMessages, 2500);

    uploadBtn.addEventListener('click', () => {
      const files = selectedFiles();
      clearMessage();
      resultBox.hidden = true;
      resultList.innerHTML = '';

      if (files.length === 0) {
        setMessage('error', '请先点击“选择文件”，再开始发送。');
        return;
      }

      const formData = new FormData();
      files.forEach((file) => formData.append('files', file));

      const xhr = new XMLHttpRequest();
      uploadBtn.disabled = true;
      setProgress(3, '正在发送，请不要关闭页面...');

      xhr.upload.addEventListener('progress', (event) => {
        if (!event.lengthComputable) return;
        const percent = Math.round((event.loaded / event.total) * 100);
        setProgress(percent, `正在发送 ${percent}%`);
      });

      xhr.addEventListener('load', () => {
        uploadBtn.disabled = false;

        let data = {};
        try {
          data = JSON.parse(xhr.responseText || '{}');
        } catch (error) {
          setMessage('error', '服务器返回内容异常，请联系接收方确认服务是否正常。');
          setProgress(0, '发送失败');
          return;
        }

        if (xhr.status < 200 || xhr.status >= 300 || data.success === false) {
          setMessage('error', data.message || '发送失败，请确认文件大小是否符合要求。');
          setProgress(0, '发送失败');
          return;
        }

        const uploaded = data.files || [];
        setProgress(100, '发送完成');
        setMessage('success', `发送成功，共 ${uploaded.length} 个文件。`);
        resultBox.hidden = false;
        resultList.innerHTML = uploaded.map((file) => `<li>${escapeHtml(file.originalName)}</li>`).join('');
        fileInput.value = '';
        fileSummary.textContent = '支持任意格式，可一次选择多个';
        renderSelectedFiles([]);
      });

      xhr.addEventListener('error', () => {
        uploadBtn.disabled = false;
        setProgress(0, '发送失败');
        setMessage('error', '无法连接接收方服务，请确认链接是否有效，或联系接收方重新发送。');
      });

      xhr.addEventListener('abort', () => {
        uploadBtn.disabled = false;
        setProgress(0, '发送已取消');
        setMessage('error', '发送已取消。');
      });

      xhr.open('POST', `/api/upload${window.location.search || ''}`);
      xhr.send(formData);
    });
  }

  initAdminPage();
  initUploadPage();
})();
