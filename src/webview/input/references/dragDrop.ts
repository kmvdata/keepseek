import type { WebviewFragment } from '../composition';

export const dragDropDeclarationFragment: WebviewFragment = {
  id: 'references.drag-drop.declaration',
  source: `
      var dropZone = promptInput.closest('.composer-input-inner') || promptInput;
      var dropArea = promptInput.closest('.composer-input-wrap') || dropZone;
      var dragDepth = 0;
`.slice(1)
};

export const dragDropExtractionFragment: WebviewFragment = {
  id: 'references.drag-drop.extraction',
  source: `
      function hasType(dt, name) {
        if (!dt.types) { return false; }
        var expected = name.toLowerCase();
        if (dt.types.contains) {
          return dt.types.contains(name) || dt.types.contains(expected);
        }
        for (var i = 0; i < dt.types.length; i++) {
          if (String(dt.types[i]).toLowerCase() === expected) { return true; }
        }
        return false;
      }

      function addReference(references, seen, value, excludedNames) {
        var reference = normalizeDraggedReference(value);
        if (!reference) { return; }
        var key = makeFileHref(reference);
        if (excludedNames && excludedNames[attachmentDropNameKey(reference.path)]) { return; }
        if (seen[key]) { return; }
        seen[key] = true;
        references.push(reference);
      }

      function extractFileReferences(dataTransfer, allowPlainTextPaths, excludedNames) {
        var references = [];
        var dt = dataTransfer;
        var seen = Object.create(null);
        if (!dt) { return references; }

        if (dt.files && dt.files.length) {
          for (var i = 0; i < dt.files.length; i++) {
            var filePath = dt.files[i].path;
            if (filePath) {
              addReference(references, seen, filePath, excludedNames);
            }
          }
        }

        if (dt.items && dt.items.length) {
          for (var i1 = 0; i1 < dt.items.length; i1++) {
            var item = dt.items[i1];
            if (item.kind !== 'file' || !item.getAsFile) { continue; }
            var file = item.getAsFile();
            if (file && file.path) {
              addReference(references, seen, file.path, excludedNames);
            }
          }
        }

        if (hasType(dt, 'text/uri-list')) {
          var uriList = dt.getData('text/uri-list');
          if (uriList) {
            addReferenceList(references, seen, uriList, excludedNames);
          }
        }

        if (hasType(dt, 'application/vnd.code.uri-list')) {
          var codeUris = dt.getData('application/vnd.code.uri-list');
          if (codeUris) {
            addReferenceList(references, seen, codeUris, excludedNames);
          }
        }

        if (hasType(dt, 'text/plain')) {
          var text = dt.getData('text/plain');
          addPlainTextReferences(references, seen, text, allowPlainTextPaths !== false, excludedNames);
        }

        return references;
      }

      function extractDroppedFilesWithoutPath(dataTransfer) {
        var files = [];
        var dt = dataTransfer;
        var seen = Object.create(null);
        if (!dt) { return files; }

        function addFile(file) {
          if (!file || file.path || attachmentLooksLikeImage(file)) { return; }
          var key = [
            file.name || '',
            String(file.size || 0),
            String(file.lastModified || 0)
          ].join(':');
          if (seen[key]) { return; }
          seen[key] = true;
          files.push(file);
        }

        if (dt.files && dt.files.length) {
          for (var i = 0; i < dt.files.length; i++) {
            addFile(dt.files[i]);
          }
        }

        if (dt.items && dt.items.length) {
          for (var i1 = 0; i1 < dt.items.length; i1++) {
            var item = dt.items[i1];
            if (item.kind !== 'file' || !item.getAsFile) { continue; }
            addFile(item.getAsFile());
          }
        }

        return files;
      }

      var DROPPED_FILE_UPLOAD_CHUNK_BYTES = 262144;
      var DROPPED_FILE_UPLOAD_BASE64_SEGMENT_BYTES = 32768;
      var droppedFileUploadRequestSeq = 0;
      var droppedFileUploadPending = Object.create(null);
      var droppedFileUploadActiveSessionId = '';

      function droppedFileUploadWait(kind, key) {
        return new Promise(function(resolve) {
          var table = droppedFileUploadPending[kind];
          if (!table) {
            table = droppedFileUploadPending[kind] = Object.create(null);
          }
          table[key] = resolve;
        });
      }

      function droppedFileUploadResolve(kind, key, value) {
        var table = droppedFileUploadPending[kind];
        var resolve = table && table[key];
        if (!resolve) { return false; }
        delete table[key];
        resolve(value);
        return true;
      }

      function droppedFileUploadFailAll(reason) {
        var failure = { ok: false, reason: reason };
        var kinds = Object.keys(droppedFileUploadPending);
        for (var k = 0; k < kinds.length; k++) {
          var table = droppedFileUploadPending[kinds[k]];
          var keys = Object.keys(table);
          for (var j = 0; j < keys.length; j++) {
            droppedFileUploadResolve(kinds[k], keys[j], failure);
          }
        }
      }

      function droppedFileBytesToBase64(bytes) {
        var binary = '';
        for (var i = 0; i < bytes.length; i += DROPPED_FILE_UPLOAD_BASE64_SEGMENT_BYTES) {
          var chunk = bytes.subarray(i, Math.min(bytes.length, i + DROPPED_FILE_UPLOAD_BASE64_SEGMENT_BYTES));
          binary += String.fromCharCode.apply(null, Array.from(chunk));
        }
        return btoa(binary);
      }

      function uploadDroppedFileToHost(file, sessionId) {
        if (!file || !file.name || typeof file.size !== 'number'
          || !Number.isFinite(file.size) || file.size < 0) {
          return Promise.resolve({ ok: false, reason: 'invalid_metadata' });
        }
        if (typeof file.slice !== 'function') {
          return Promise.resolve({ ok: false, reason: 'transfer_unavailable' });
        }
        if (state.activeSessionId !== sessionId) {
          return Promise.resolve({ ok: false, reason: 'invalid_session' });
        }
        droppedFileUploadRequestSeq += 1;
        var requestId = 'drop-' + droppedFileUploadRequestSeq + '-' + Date.now();
        var started = droppedFileUploadWait('started', requestId);
        vscode.postMessage({
          type: 'beginDroppedFileUpload',
          requestId: requestId,
          sessionId: sessionId,
          name: String(file.name),
          size: file.size,
          mimeType: String(file.type || ''),
          lastModified: Number(file.lastModified) || 0
        });
        return started.then(function(begin) {
          if (!begin || !begin.ok) {
            return begin || { ok: false, reason: 'write_failed' };
          }
          var uploadId = begin.uploadId;
          var offset = 0;
          var total = file.size;
          function abort(reason) {
            vscode.postMessage({ type: 'abortDroppedFileUpload', uploadId: uploadId });
            return { ok: false, reason: reason };
          }
          function finish() {
            if (state.activeSessionId !== sessionId) {
              return Promise.resolve(abort('invalid_session'));
            }
            var finished = droppedFileUploadWait('finished', uploadId);
            vscode.postMessage({ type: 'finishDroppedFileUpload', uploadId: uploadId });
            return finished;
          }
          function sendNext() {
            if (state.activeSessionId !== sessionId) {
              return Promise.resolve(abort('invalid_session'));
            }
            if (offset >= total) {
              return finish();
            }
            var end = Math.min(total, offset + DROPPED_FILE_UPLOAD_CHUNK_BYTES);
            var slice = file.slice(offset, end);
            if (!slice || typeof slice.arrayBuffer !== 'function') {
              return Promise.resolve(abort('transfer_unavailable'));
            }
            return slice.arrayBuffer().then(function(buffer) {
              if (state.activeSessionId !== sessionId) {
                return abort('invalid_session');
              }
              var bytes = new Uint8Array(buffer);
              if (!bytes.length) {
                return abort('read_failed');
              }
              var dataBase64 = droppedFileBytesToBase64(bytes);
              var ack = droppedFileUploadWait('ack', uploadId);
              vscode.postMessage({
                type: 'appendDroppedFileUpload',
                uploadId: uploadId,
                offset: offset,
                dataBase64: dataBase64
              });
              return ack.then(function(result) {
                if (!result || !result.ok) {
                  return result || { ok: false, reason: 'write_failed' };
                }
                if (result.nextOffset !== end) {
                  return abort('invalid_offset');
                }
                offset = end;
                return sendNext();
              });
            }).catch(function() {
              return abort('read_failed');
            });
          }
          return sendNext();
        });
      }

      function importDroppedFilesWithoutPath(files) {
        var sessionId = state.activeSessionId || '';
        droppedFileUploadActiveSessionId = sessionId;
        setComposerStatus(t('importingDroppedFiles'));
        var failures = [];
        var chain = Promise.resolve();
        for (var i = 0; i < files.length; i++) {
          (function(file) {
            chain = chain.then(function() {
              if (state.activeSessionId !== sessionId) { return; }
              return uploadDroppedFileToHost(file, sessionId).then(function(result) {
                if (!result || result.ok) { return; }
                if (result.reason === 'invalid_session') { return; }
                failures.push(result.reason || 'write_failed');
              });
            });
          })(files[i]);
        }
        chain.then(function() {
          droppedFileUploadActiveSessionId = '';
          if (!failures.length || state.activeSessionId !== sessionId) { return; }
          var reason = failures.indexOf('too_large') >= 0 ? 'too_large' : failures[0];
          setComposerStatus(reason === 'too_large'
            ? t('droppedFileTooLarge')
            : reason === 'storage_unavailable'
              ? t('droppedFileStagingUnavailable')
              : t('droppedFileUploadFailed'));
          vscode.postMessage({
            type: 'requestDroppedFileFallback',
            sessionId: sessionId,
            reason: reason,
            count: failures.length
          });
        }).catch(function() {
          droppedFileUploadActiveSessionId = '';
          setComposerStatus(t('droppedFileUploadFailed'));
        });
      }

      window.addEventListener('message', function(event) {
        var msg = event.data;
        if (!msg || !msg.type) { return; }
        if (msg.type === 'sessionChanged') {
          if (droppedFileUploadActiveSessionId && msg.sessionId
            && msg.sessionId !== droppedFileUploadActiveSessionId) {
            droppedFileUploadFailAll('invalid_session');
          }
          return;
        }
        if (msg.type === 'droppedFileUploadStarted') {
          droppedFileUploadResolve('started', msg.requestId, { ok: true, uploadId: msg.uploadId });
          return;
        }
        if (msg.type === 'droppedFileUploadRejected') {
          droppedFileUploadResolve('started', msg.requestId, { ok: false, reason: msg.reason });
          return;
        }
        if (msg.type === 'droppedFileUploadChunkAck') {
          droppedFileUploadResolve('ack', msg.uploadId, { ok: true, nextOffset: msg.nextOffset });
          return;
        }
        if (msg.type === 'droppedFileUploadFinished') {
          droppedFileUploadResolve('finished', msg.uploadId, { ok: true });
          return;
        }
        if (msg.type === 'droppedFileUploadFailed') {
          droppedFileUploadResolve('ack', msg.uploadId, { ok: false, reason: msg.reason });
          droppedFileUploadResolve('finished', msg.uploadId, { ok: false, reason: msg.reason });
        }
      });

      function addReferenceList(references, seen, value, excludedNames) {
        var entries = splitDragLines(value);
        for (var i = 0; i < entries.length; i++) {
          var entry = entries[i].trim();
          if (!entry || entry.charAt(0) === '#') { continue; }
          addReference(references, seen, entry, excludedNames);
        }
      }

`.slice(1)
};

export const dragDropAreaFragment: WebviewFragment = {
  id: 'references.drag-drop.area',
  source: `
      function isInsideDropArea(target) {
        return target instanceof Node && (target === dropArea || dropArea.contains(target));
      }

      function setDragOver(active) {
        dropZone.classList.toggle('drag-over', active);
        promptInput.classList.toggle('drag-over', active);
      }

      function placeCaretFromDropPoint(event) {
        var range = null;
        if (document.caretRangeFromPoint) {
          range = document.caretRangeFromPoint(event.clientX, event.clientY);
        } else if (document.caretPositionFromPoint) {
          var position = document.caretPositionFromPoint(event.clientX, event.clientY);
          if (position) {
            range = document.createRange();
            range.setStart(position.offsetNode, position.offset);
            range.collapse(true);
          }
        }

        if (!range || !isRangeInsidePrompt(range)) {
          range = getPromptEndRange();
        }
        setPromptSelectionRange(range);
        savePromptSelection();
      }

`.slice(1)
};

export const dragDropBindingsFragment: WebviewFragment = {
  id: 'references.drag-drop.bindings',
  source: `
      document.addEventListener('dragover', function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) {
          e.dataTransfer.dropEffect = 'copy';
        }
      }, true);

      document.addEventListener('dragenter', function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (isInsideDropArea(e.target)) {
          dragDepth += 1;
          setDragOver(true);
        }
      }, true);

      document.addEventListener('dragleave', function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (isInsideDropArea(e.target)) {
          dragDepth = Math.max(0, dragDepth - 1);
          if (dragDepth === 0 || !isInsideDropArea(e.relatedTarget)) {
            dragDepth = 0;
            setDragOver(false);
          }
        }
      }, true);

      document.addEventListener('drop', function (e) {
        e.preventDefault();
        e.stopPropagation();
        setDragOver(false);
        dragDepth = 0;

        if (!isInsideDropArea(e.target)) { return; }

        placeCaretFromDropPoint(e);
        var droppedImages = attachmentDroppedImageFiles(e.dataTransfer);
        var droppedImagePaths = attachmentDroppedImagePaths(e.dataTransfer);
        if (droppedImages.files.length) {
          // One file, one representation: the thumbnail replaces any reference to
          // the same path instead of being added next to it.
          removePromptFileReferences(attachmentDroppedFilePaths(droppedImages.files));
          attachmentAddFiles(droppedImages.files);
        }
        if (droppedImagePaths.paths.length) {
          // An image may arrive through both channels (File objects plus a text
          // path). It is still one file with one representation: paths already
          // represented by a dropped File are not sent a second time.
          removePromptFileReferences(droppedImagePaths.paths);
          var ingestPaths = [];
          for (var p = 0; p < droppedImagePaths.paths.length; p++) {
            var pathNameKey = attachmentDropNameKey(droppedImagePaths.paths[p]);
            if (pathNameKey && droppedImages.names[pathNameKey]) { continue; }
            ingestPaths.push(droppedImagePaths.paths[p]);
          }
          if (ingestPaths.length) {
            // The host reads the bytes once and stages the image like a picker.
            vscode.postMessage({
              type: 'ingestComposerImagePaths',
              paths: ingestPaths,
              sessionId: state.activeSessionId
            });
          }
        }
        var excludedNames = Object.assign(Object.create(null), droppedImages.names, droppedImagePaths.names);
        var references = extractFileReferences(e.dataTransfer, true, excludedNames);
        if (references.length) {
          insertFileReferences(references);
          return;
        }

        var droppedFiles = extractDroppedFilesWithoutPath(e.dataTransfer, excludedNames);
        if (droppedFiles.length) {
          importDroppedFilesWithoutPath(droppedFiles);
          return;
        }

        if (!droppedImages.files.length && !droppedImagePaths.paths.length) {
          setComposerStatus(t('noReferencePath'));
        }
      }, true);

`.slice(1)
};
