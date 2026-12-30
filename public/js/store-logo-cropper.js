/**
 * Store Logo Image Cropper (Cropper.js v1.6.2)
 * Reusable controller for Add Store (/tool/addshop), Edit Store (/tool/approvedshop/:id),
 * and Store Settings (/tool/storesetting).
 *
 * Opens the Cropper.js modal automatically when the user picks a Store Logo file,
 * stages the cropped File onto the native <input type="file" name="logo"> via DataTransfer,
 * updates the live preview card, and preserves previously staged logos if the modal is cancelled.
 */
(function (window) {
    'use strict';

    var PRESETS = {
        '1:1': {
            key: '1:1',
            ratio: 1,
            outW: 500,
            outH: 500,
            prevW: 140,
            prevH: 140,
            badge: '1:1 Square · 500 × 500 px'
        },
        'free': {
            key: 'free',
            ratio: NaN,
            outW: 600,
            outH: 600,
            prevW: 160,
            prevH: 110,
            badge: 'Custom Crop · Up to 600 px'
        }
    };

    var ALLOWED_MIMES = ['image/png', 'image/jpeg', 'image/jpg', 'image/webp'];
    var ALLOWED_EXT_RE = /\.(png|jpe?g|webp)$/i;
    var MAX_RAW_BYTES = 15 * 1024 * 1024; // 15MB source photo cap before client-side resize/crop
    var MAX_PNG_OUTPUT_BYTES = 1.8 * 1024 * 1024; // Keep safely under multer's 2MB limit

    function notifyError(msg) {
        if (typeof window.toastr !== 'undefined') {
            window.toastr.error(msg);
        } else {
            window.alert(msg);
        }
    }

    function notifySuccess(msg) {
        if (typeof window.toastr !== 'undefined') {
            window.toastr.success(msg);
        }
    }

    window.StoreLogoCropper = {
        init: function (options) {
            var cfg = Object.assign({
                fileInputId: 'file-1',
                previewImgId: 'file-preview',
                placeholderBoxId: 'placeholder-box',
                resetBtnId: 'btn-reset-preview',
                recropBtnId: 'btn-recrop-logo',
                errorElId: 'ImgRequired',
                modalId: 'storeLogoCropModal',
                targetImgId: 'storeLogoCropTarget',
                confirmBtnId: 'btnConfirmStoreLogoCrop',
                cancelBtnId: 'btnCancelStoreLogoCrop',
                closeXBtnId: 'btnCloseStoreLogoCropX',
                existingLogoUrl: ''
            }, options || {});

            var fileInput = document.getElementById(cfg.fileInputId);
            var previewImg = document.getElementById(cfg.previewImgId);
            var placeholderBox = cfg.placeholderBoxId ? document.getElementById(cfg.placeholderBoxId) : null;
            var resetBtn = cfg.resetBtnId ? document.getElementById(cfg.resetBtnId) : null;
            var recropBtn = cfg.recropBtnId ? document.getElementById(cfg.recropBtnId) : null;
            var errorEl = cfg.errorElId ? document.getElementById(cfg.errorElId) : null;
            var modalEl = document.getElementById(cfg.modalId);
            var targetImg = document.getElementById(cfg.targetImgId);
            var confirmBtn = document.getElementById(cfg.confirmBtnId);
            var cancelBtn = document.getElementById(cfg.cancelBtnId);
            var closeXBtn = document.getElementById(cfg.closeXBtnId);
            var spinnerEl = document.getElementById('storeLogoCropSpinner');
            var iconEl = document.getElementById('storeLogoCropIcon');
            var btnTextEl = document.getElementById('storeLogoCropBtnText');
            var errorAlertEl = document.getElementById('storeLogoCropErrorAlert');
            var errorTextEl = document.getElementById('storeLogoCropErrorText');
            var livePreviewBox = document.getElementById('storeLogoCropLivePreviewBox');
            var specBadgeEl = document.getElementById('storeLogoCropSpecBadge');
            var ratioButtonsWrap = document.getElementById('storeLogoCropRatioButtons');

            if (!fileInput || !previewImg || !modalEl || !targetImg || !confirmBtn) {
                return null;
            }

            if (fileInput.disabled) {
                return null;
            }

            var cropper = null;
            var activePreset = PRESETS['1:1'];
            var scaleX = 1;
            var scaleY = 1;
            var isProcessing = false;
            var isStagingFile = false;
            var wasConfirmed = false;

            // Active session state
            var pendingRawFile = null;
            var pendingObjectUrl = null;
            var pendingFileName = 'store-logo.png';
            var pendingMimeType = 'image/png';

            // Committed state (preserved if user opens picker again and cancels)
            var committedCroppedFile = null;
            var committedRawFile = null;
            var committedPreviewUrl = null;

            function showModalError(msg) {
                if (errorTextEl) errorTextEl.textContent = msg;
                if (errorAlertEl) errorAlertEl.classList.remove('d-none');
            }

            function clearModalError() {
                if (errorTextEl) errorTextEl.textContent = '';
                if (errorAlertEl) errorAlertEl.classList.add('d-none');
            }

            function setProcessingState(busy) {
                isProcessing = busy;
                if (confirmBtn) confirmBtn.disabled = busy;
                if (cancelBtn) cancelBtn.disabled = busy;
                if (closeXBtn) closeXBtn.disabled = busy;
                if (spinnerEl) spinnerEl.classList.toggle('d-none', !busy);
                if (iconEl) iconEl.classList.toggle('d-none', busy);
                if (btnTextEl) btnTextEl.textContent = busy ? 'Applying...' : 'Confirm & Apply';
            }

            function assignFileToInput(file) {
                isStagingFile = true;
                try {
                    if (!file) {
                        fileInput.value = '';
                    } else if (typeof window.DataTransfer !== 'undefined') {
                        var dt = new window.DataTransfer();
                        dt.items.add(file);
                        fileInput.files = dt.files;
                    }
                } catch (err) {
                    console.warn('[StoreLogoCropper] Unable to assign file via DataTransfer:', err);
                } finally {
                    isStagingFile = false;
                }
            }

            function applyPresetUi(preset) {
                activePreset = preset;
                if (livePreviewBox) {
                    livePreviewBox.style.width = preset.prevW + 'px';
                    livePreviewBox.style.height = preset.prevH + 'px';
                }
                if (specBadgeEl) {
                    specBadgeEl.textContent = preset.badge;
                }
                if (ratioButtonsWrap) {
                    ratioButtonsWrap.querySelectorAll('button[data-preset-key]').forEach(function (btn) {
                        var isMatch = btn.getAttribute('data-preset-key') === preset.key;
                        btn.classList.toggle('btn-primary', isMatch);
                        btn.classList.toggle('btn-outline-secondary', !isMatch);
                    });
                }
                if (cropper) {
                    cropper.setAspectRatio(preset.ratio);
                }
            }

            function cleanupPendingUrl() {
                if (pendingObjectUrl) {
                    try { URL.revokeObjectURL(pendingObjectUrl); } catch (e) {}
                    pendingObjectUrl = null;
                }
            }

            function openModalWithSource(srcUrl, fileName, mimeType, rawFile) {
                cleanupPendingUrl();
                wasConfirmed = false;
                pendingRawFile = rawFile || null;
                pendingFileName = fileName || 'store-logo.png';
                pendingMimeType = mimeType || 'image/png';

                if (srcUrl && srcUrl.indexOf('blob:') === 0) {
                    pendingObjectUrl = srcUrl;
                }

                clearModalError();
                setProcessingState(false);
                applyPresetUi(PRESETS['1:1']);
                targetImg.src = srcUrl;

                var bsModal = window.bootstrap.Modal.getOrCreateInstance(modalEl);
                bsModal.show();
            }

            function validateFile(file) {
                if (!file) return 'No image file selected.';
                var mime = String(file.type || '').toLowerCase();
                var mimeOk = ALLOWED_MIMES.indexOf(mime) !== -1 || (!mime && ALLOWED_EXT_RE.test(file.name || ''));
                if (!mimeOk) {
                    return 'Only PNG, JPG, JPEG, and WebP images are supported.';
                }
                if (file.size > MAX_RAW_BYTES) {
                    return 'Please select an image smaller than 15MB.';
                }
                return null;
            }

            // 1. Open cropper immediately when user picks a Store Logo file
            fileInput.addEventListener('change', function (e) {
                if (isStagingFile) return;
                var file = e.target.files && e.target.files[0];
                if (!file) return;

                var errMsg = validateFile(file);
                if (errMsg) {
                    notifyError(errMsg);
                    assignFileToInput(committedCroppedFile);
                    return;
                }

                var blobUrl = URL.createObjectURL(file);
                openModalWithSource(blobUrl, file.name, file.type || 'image/png', file);
            });

            // 2. Optional "Re-crop / Adjust Logo" button
            if (recropBtn) {
                recropBtn.addEventListener('click', function () {
                    if (committedRawFile) {
                        var rawUrl = URL.createObjectURL(committedRawFile);
                        openModalWithSource(rawUrl, committedRawFile.name, committedRawFile.type || 'image/png', committedRawFile);
                        return;
                    }
                    if (cfg.existingLogoUrl) {
                        var pathParts = cfg.existingLogoUrl.split('/');
                        var existingName = (pathParts[pathParts.length - 1] || 'store-logo.png').split('?')[0];
                        var existingMime = /\.jpe?g$/i.test(existingName) ? 'image/jpeg' : 'image/png';
                        openModalWithSource(cfg.existingLogoUrl, existingName, existingMime, null);
                    }
                });
            }

            // Guard against broken image loads inside the cropper stage
            targetImg.addEventListener('error', function () {
                if (!targetImg.getAttribute('src')) return;
                showModalError('Could not load the selected image. Please choose a valid PNG, JPG, or WebP file.');
            });

            // 3. Aspect ratio preset buttons
            if (ratioButtonsWrap) {
                ratioButtonsWrap.querySelectorAll('button[data-preset-key]').forEach(function (btn) {
                    btn.addEventListener('click', function () {
                        var key = btn.getAttribute('data-preset-key');
                        if (PRESETS[key]) {
                            applyPresetUi(PRESETS[key]);
                        }
                    });
                });
            }

            // 4. Bootstrap modal lifecycle
            modalEl.addEventListener('shown.bs.modal', function () {
                if (cropper) {
                    cropper.destroy();
                    cropper = null;
                }
                scaleX = 1;
                scaleY = 1;

                if (typeof window.Cropper === 'undefined') {
                    showModalError('Image crop tool failed to load. Please refresh and try again.');
                    return;
                }

                cropper = new window.Cropper(targetImg, {
                    aspectRatio: activePreset ? activePreset.ratio : 1,
                    viewMode: 1,
                    dragMode: 'move',
                    autoCropArea: 0.9,
                    responsive: true,
                    restore: false,
                    guides: true,
                    center: true,
                    highlight: false,
                    cropBoxMovable: true,
                    cropBoxResizable: true,
                    toggleDragModeOnDblclick: false,
                    preview: '.store-logo-crop-live-preview',
                    checkOrientation: true
                });
            });

            modalEl.addEventListener('hide.bs.modal', function (ev) {
                if (isProcessing) ev.preventDefault();
            });

            modalEl.addEventListener('hidden.bs.modal', function () {
                if (cropper) {
                    cropper.destroy();
                    cropper = null;
                }
                cleanupPendingUrl();
                targetImg.removeAttribute('src');
                pendingRawFile = null;

                // If dismissed/cancelled without confirming, restore previously committed cropped file (or clear)
                if (!wasConfirmed) {
                    assignFileToInput(committedCroppedFile);
                }

                wasConfirmed = false;
                clearModalError();
                setProcessingState(false);
            });

            // 5. Transform toolbar buttons
            var btnZoomIn = document.getElementById('storeLogoCropZoomIn');
            var btnZoomOut = document.getElementById('storeLogoCropZoomOut');
            var btnRotateLeft = document.getElementById('storeLogoCropRotateLeft');
            var btnRotateRight = document.getElementById('storeLogoCropRotateRight');
            var btnFlipH = document.getElementById('storeLogoCropFlipH');
            var btnFlipV = document.getElementById('storeLogoCropFlipV');
            var btnReset = document.getElementById('storeLogoCropReset');

            if (btnZoomIn) btnZoomIn.addEventListener('click', function () { if (cropper) cropper.zoom(0.1); });
            if (btnZoomOut) btnZoomOut.addEventListener('click', function () { if (cropper) cropper.zoom(-0.1); });
            if (btnRotateLeft) btnRotateLeft.addEventListener('click', function () { if (cropper) cropper.rotate(-90); });
            if (btnRotateRight) btnRotateRight.addEventListener('click', function () { if (cropper) cropper.rotate(90); });
            if (btnFlipH) btnFlipH.addEventListener('click', function () {
                if (cropper) {
                    scaleX = -scaleX;
                    cropper.scaleX(scaleX);
                }
            });
            if (btnFlipV) btnFlipV.addEventListener('click', function () {
                if (cropper) {
                    scaleY = -scaleY;
                    cropper.scaleY(scaleY);
                }
            });
            if (btnReset) btnReset.addEventListener('click', function () {
                if (cropper) {
                    scaleX = 1;
                    scaleY = 1;
                    cropper.reset();
                }
            });

            // 6. Finalize & stage cropped logo onto native <input name="logo">
            function finalizeCroppedBlob(blob, outputMime, outputExt) {
                var baseName = String(pendingFileName || 'store-logo')
                    .replace(/\.[^/.]+$/, '')
                    .replace(/[^a-zA-Z0-9_-]/g, '_')
                    .slice(0, 48) || 'store-logo';
                var finalName = baseName + '-cropped' + outputExt;
                var croppedFile = new File([blob], finalName, {
                    type: outputMime,
                    lastModified: Date.now()
                });

                committedCroppedFile = croppedFile;
                if (pendingRawFile) {
                    committedRawFile = pendingRawFile;
                }

                assignFileToInput(croppedFile);

                if (committedPreviewUrl) {
                    try { URL.revokeObjectURL(committedPreviewUrl); } catch (e) {}
                }
                committedPreviewUrl = URL.createObjectURL(blob);

                previewImg.src = committedPreviewUrl;
                previewImg.classList.remove('d-none');
                if (placeholderBox) placeholderBox.classList.add('d-none');
                if (resetBtn) resetBtn.classList.remove('d-none');
                if (recropBtn) recropBtn.classList.remove('d-none');
                if (errorEl) errorEl.classList.add('d-none');

                wasConfirmed = true;
                setProcessingState(false);

                var bsModal = window.bootstrap.Modal.getInstance(modalEl);
                if (bsModal) bsModal.hide();

                notifySuccess('Store logo cropped and ready to save.');
            }

            confirmBtn.addEventListener('click', function () {
                if (!cropper || isProcessing) return;
                clearModalError();
                setProcessingState(true);

                var mimeLow = String(pendingMimeType || '').toLowerCase();
                var keepAlpha = (mimeLow === 'image/png' || mimeLow === 'image/webp');
                var outputMime = keepAlpha ? 'image/png' : 'image/jpeg';
                var outputExt = keepAlpha ? '.png' : '.jpg';

                var canvasOpts = Number.isNaN(activePreset.ratio)
                    ? {
                        maxWidth: activePreset.outW,
                        maxHeight: activePreset.outH,
                        fillColor: keepAlpha ? 'transparent' : '#ffffff',
                        imageSmoothingEnabled: true,
                        imageSmoothingQuality: 'high'
                    }
                    : {
                        width: activePreset.outW,
                        height: activePreset.outH,
                        fillColor: keepAlpha ? 'transparent' : '#ffffff',
                        imageSmoothingEnabled: true,
                        imageSmoothingQuality: 'high'
                    };

                var canvas = null;
                try {
                    canvas = cropper.getCroppedCanvas(canvasOpts);
                } catch (err) {
                    console.error('[StoreLogoCropper] getCroppedCanvas failed:', err);
                }

                if (!canvas) {
                    showModalError('Unable to generate cropped image. Please try selecting the image again.');
                    setProcessingState(false);
                    return;
                }

                canvas.toBlob(function (blob) {
                    if (!blob) {
                        showModalError('Unable to encode cropped image. Please try again.');
                        setProcessingState(false);
                        return;
                    }

                    // Keep file safely below Multer's 2MB upload cap
                    if (keepAlpha && blob.size > MAX_PNG_OUTPUT_BYTES) {
                        var jpgOpts = Object.assign({}, canvasOpts, { fillColor: '#ffffff' });
                        var jpgCanvas = cropper.getCroppedCanvas(jpgOpts);
                        if (jpgCanvas) {
                            jpgCanvas.toBlob(function (jpgBlob) {
                                if (!jpgBlob) {
                                    showModalError('Unable to compress cropped image. Please try again.');
                                    setProcessingState(false);
                                    return;
                                }
                                finalizeCroppedBlob(jpgBlob, 'image/jpeg', '.jpg');
                            }, 'image/jpeg', 0.92);
                            return;
                        }
                    }

                    finalizeCroppedBlob(blob, outputMime, outputExt);
                }, outputMime, keepAlpha ? undefined : 0.92);
            });

            // 7. Reset / Revert helper
            function reset() {
                committedCroppedFile = null;
                committedRawFile = null;
                if (committedPreviewUrl) {
                    try { URL.revokeObjectURL(committedPreviewUrl); } catch (e) {}
                    committedPreviewUrl = null;
                }
                assignFileToInput(null);

                if (cfg.existingLogoUrl) {
                    previewImg.src = cfg.existingLogoUrl;
                    previewImg.classList.remove('d-none');
                    if (placeholderBox) placeholderBox.classList.add('d-none');
                    if (recropBtn) recropBtn.classList.remove('d-none');
                } else {
                    previewImg.src = '';
                    previewImg.classList.add('d-none');
                    if (placeholderBox) placeholderBox.classList.remove('d-none');
                    if (recropBtn) recropBtn.classList.add('d-none');
                }
                if (resetBtn) resetBtn.classList.add('d-none');
            }

            return {
                reset: reset
            };
        }
    };
})(window);
