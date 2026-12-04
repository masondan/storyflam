<script lang="ts">
  import { onMount, onDestroy, tick } from 'svelte'
  import { fly } from 'svelte/transition'
  import {
    writeDrawerOpen,
    previewDrawerOpen,
    editingStory,
    session,
    teamColors,
    showNotification
  } from '$lib/stores'
  import { uploadImage, getOptimizedUrl, uploadVideo, getOptimizedVideoUrl, compressImage, uploadVideoChunked, MAX_IMAGE_FILE_SIZE, ALLOWED_IMAGE_TYPES, ALLOWED_VIDEO_TYPES, MAX_CAROUSEL_IMAGES, type ChunkedUploadState } from '$lib/cloudinary'
  import { createStory, updateStory, publishStory, acquireLock, releaseLock, refreshLock } from '$lib/stories'
  import { logActivity } from '$lib/activity'
  import { renderContent } from '$lib/content'
  import { initPlyrInContainer, stripPlyrMarkup } from '$lib/plyr-init'
  import PreviewDrawer from './PreviewDrawer.svelte'
  import LockWarning from './LockWarning.svelte'
  import LinkModal from './LinkModal.svelte'

  let title = ''
  let imageFileInput: HTMLInputElement
  let videoFileInput: HTMLInputElement
  let carouselFileInput: HTMLInputElement

  let showPublishToolbar = false
  let showSaveToolbar = false
  let saving = false
  let lastSavedTime: number | null = null
  let autoSaveTimer: ReturnType<typeof setTimeout> | null = null
  let periodicAutoSaveTimer: ReturnType<typeof setInterval> | null = null

  // Quill editor
  let editorContainer: HTMLDivElement
  let quillInstance: any = null
  let uploadingVideo = false
  let uploadingImage = false
  let uploadingCarousel = false
  let carouselUploadProgress: { current: number; total: number } | null = null
  let videoUploadProgress = 0
  let videoUploadError: { placeholderId: string; message: string } | null = null
  let videoUploadState: ChunkedUploadState | null = null
  let currentVideoFile: File | null = null

  // Lock state
  let isLocked = false
  let lockedBy: string | null = null
  let lockRefreshTimer: ReturnType<typeof setInterval> | null = null

  const AUTOSAVE_DELAY = 3000
  const LOCK_REFRESH_INTERVAL = 3 * 60 * 1000 // 3 minutes (server timeout is 5 minutes)

  // Keyboard detection for toolbar positioning
  let keyboardHeight = 0
  let isKeyboardVisible = false
  let toolbarBottomPosition = 0

  // Link modal state
  let showLinkModal = false
  let linkInitialText = ''

  // Media delete overlay state (images and carousels — click-based)
  let deleteOverlay: { type: 'image' | 'carousel', element: HTMLElement } | null = null

  // Video wrappers currently showing Plyr controls (delete button synced to control visibility)
  let videoWrappersWithControls: HTMLElement[] = []
  let videoControlsObserver: MutationObserver | null = null

  // Plyr cleanup for editor videos
  let cleanupPlyr: (() => void) | null = null

  // Toolbar active state tracking
  let isBoldActive = false
  let isHeadingActive = false
  let isLinkActive = false
  
  // Media dropdown state
  let showMediaDropdown = false

  $: canPublish = title.trim().length > 0 && !!$session?.publicationName
  $: isEditingExisting = !!$editingStory.id
  $: isPublishedStory = $editingStory.status === 'published'

  // Reset state when drawer opens
  $: if ($writeDrawerOpen) {
    initializeDrawer()
  }

  async function initializeDrawer() {
    const story = $editingStory
    
    // Reset lock state
    isLocked = false
    lockedBy = null
    clearLockRefreshTimer()
    
    if (story.id) {
      if ($session) {
        const lockResult = await acquireLock(story.id, $session.name)
        if (!lockResult.success) {
          isLocked = true
          lockedBy = lockResult.error?.replace('Story is being edited by ', '') || 'another user'
        } else {
          startLockRefreshTimer(story.id)
        }
      }
      
      title = story.title
      lastSavedTime = story.lastSaved
    } else {
      title = ''
      lastSavedTime = null
    }
    showPublishToolbar = false
    saving = false
    
    // Clean up any existing Plyr instances
    if (cleanupPlyr) { cleanupPlyr(); cleanupPlyr = null }
    
    // Resize title textarea to fit loaded content
    await tick()
    const titleEl = document.querySelector('.title-input') as HTMLTextAreaElement
    if (titleEl) {
      titleEl.style.height = 'auto'
      titleEl.style.height = titleEl.scrollHeight + 'px'
    }
    
    // Initialize Quill after DOM update
    await initQuill()
    
    // Load content into Quill
    if (quillInstance) {
      if (story.id) {
        if (story.contentHtml) {
          // New format: load HTML directly
          quillInstance.root.innerHTML = story.contentHtml
        } else if (story.content && story.content.length > 0) {
          // Legacy format: convert blocks to HTML and load
          const html = renderContent({ blocks: story.content }, $teamColors.primary)
          quillInstance.root.innerHTML = html
        } else {
          quillInstance.setText('')
        }
      } else {
        quillInstance.setText('')
      }
      // Initialize Plyr on any videos in loaded content
      await initEditorPlyr()
    }
  }

  async function initEditorPlyr() {
    if (!editorContainer) return
    if (cleanupPlyr) { cleanupPlyr(); cleanupPlyr = null }
    await tick()
    cleanupPlyr = await initPlyrInContainer(editorContainer)
    startVideoControlsObserver()
  }

  // Tracks which video wrappers currently have visible Plyr controls so a
  // matching delete (×) button can be shown/hidden in sync, the same way
  // images always show a delete button on tap.
  function startVideoControlsObserver() {
    if (videoControlsObserver) { videoControlsObserver.disconnect(); videoControlsObserver = null }
    if (!editorContainer) return

    const updateControlsState = () => {
      if (!editorContainer) return
      const wrappers = Array.from(editorContainer.querySelectorAll('.ql-video-wrapper')) as HTMLElement[]
      videoWrappersWithControls = wrappers.filter((wrapper) => {
        const plyrEl = wrapper.querySelector('.plyr')
        if (!plyrEl) return false
        // Plyr toggles this class off/on as controls show/hide
        return !plyrEl.classList.contains('plyr--hide-controls')
      })
    }

    videoControlsObserver = new MutationObserver(() => {
      updateControlsState()
    })
    videoControlsObserver.observe(editorContainer, {
      attributes: true,
      attributeFilter: ['class'],
      subtree: true,
      childList: true
    })

    // Initial check in case controls are already visible (e.g. just uploaded)
    updateControlsState()
  }

  function stopVideoControlsObserver() {
    if (videoControlsObserver) {
      videoControlsObserver.disconnect()
      videoControlsObserver = null
    }
    videoWrappersWithControls = []
  }

  function deleteVideo(wrapperElement: HTMLElement) {
    if (!quillInstance) return
    const blot = quillInstance.constructor.find(wrapperElement)
    if (blot) {
      blot.remove()
      scheduleAutoSave()
    }
    videoWrappersWithControls = videoWrappersWithControls.filter((w) => w !== wrapperElement)
  }

  async function initQuill() {
    if (quillInstance || !editorContainer) return
    
    const Quill = (await import('quill')).default
    
    // Register a custom video blot for Cloudinary videos
    const BlockEmbed = Quill.import('blots/block/embed') as any
    
    class VideoBlot extends BlockEmbed {
      static blotName = 'cloudinary-video'
      static tagName = 'div'
      static className = 'ql-video-wrapper'
      
      static create(value: string) {
        const node = super.create() as HTMLElement
        node.setAttribute('contenteditable', 'false')
        node.classList.add('my-4', 'relative', 'group', 'w-full')
        // Set aspect ratio via inline style for consistent shimmer height
        node.style.aspectRatio = '16/9'
        
        const video = document.createElement('video')
        video.setAttribute('playsinline', '')
        video.classList.add('w-full', 'h-full', 'rounded-lg', 'opacity-0')
        video.style.pointerEvents = 'none'
        video.controls = false
        
        // Only create source element if value is a real URL, not a placeholder
        if (value && !value.startsWith('video-placeholder-')) {
          const source = document.createElement('source')
          source.setAttribute('src', getOptimizedVideoUrl(value))
          source.setAttribute('type', 'video/mp4')
          video.appendChild(source)
        }
        
        node.appendChild(video)
        node.dataset.videoUrl = value
        // Don't initialize Plyr here - store raw video HTML only
        // Plyr will be initialized in the views (PreviewDrawer, StoryReaderDrawer)
        
        return node
      }
      
      static value(node: HTMLElement): string {
        return node.dataset.videoUrl || node.querySelector('source')?.getAttribute('src') || ''
      }
    }
    
    Quill.register(VideoBlot)
    
    // Register a custom divider (horizontal rule) blot
    class DividerBlot extends BlockEmbed {
      static blotName = 'divider'
      static tagName = 'hr'
    }
    Quill.register(DividerBlot)

    // Register a custom carousel blot for multi-image galleries.
    // Markup is static (scroll-snap handles swipe/scroll with no JS) so the
    // exact HTML saved here is what renders unchanged in Preview/Reader/Share.
    class CarouselBlot extends BlockEmbed {
      static blotName = 'sf-carousel'
      static tagName = 'div'
      static className = 'sf-carousel-wrapper'

      static create(value: Array<{ url: string; width: number; height: number; publicId: string }>) {
        const node = super.create() as HTMLElement
        node.setAttribute('contenteditable', 'false')
        node.classList.add('my-4', 'relative', 'group', 'w-full')
        node.dataset.carouselImages = JSON.stringify(value || [])

        const images = value || []

        const carousel = document.createElement('div')
        carousel.className = 'sf-carousel'

        const track = document.createElement('div')
        track.className = 'sf-carousel-track'

        const dotsWrap = document.createElement('div')
        dotsWrap.className = 'sf-carousel-dots'

        images.forEach((img, i) => {
          const slide = document.createElement('div')
          slide.className = 'sf-carousel-slide'
          const imageEl = document.createElement('img')
          imageEl.src = getOptimizedUrl(img.url)
          imageEl.alt = ''
          if (img.width) imageEl.setAttribute('width', String(img.width))
          if (img.height) imageEl.setAttribute('height', String(img.height))
          slide.appendChild(imageEl)
          track.appendChild(slide)

          const dot = document.createElement('button')
          dot.type = 'button'
          dot.className = 'sf-carousel-dot' + (i === 0 ? ' active' : '')
          dot.setAttribute('aria-label', `Go to image ${i + 1}`)
          dotsWrap.appendChild(dot)
        })

        carousel.appendChild(track)
        if (images.length > 1) {
          const prevBtn = document.createElement('button')
          prevBtn.type = 'button'
          prevBtn.className = 'sf-carousel-chevron sf-carousel-prev'
          prevBtn.setAttribute('aria-label', 'Previous image')
          prevBtn.innerHTML = '<img src="/icons/icon-arrow-left.svg" alt="" />'

          const nextBtn = document.createElement('button')
          nextBtn.type = 'button'
          nextBtn.className = 'sf-carousel-chevron sf-carousel-next'
          nextBtn.setAttribute('aria-label', 'Next image')
          nextBtn.innerHTML = '<img src="/icons/icon-arrow-right.svg" alt="" />'

          // Chevrons are baked into the stored markup so Preview/Reader/Share
          // render identically; they're hidden+inert in the editor via CSS
          // (carousels stay tap-to-delete-only while editing).
          carousel.appendChild(prevBtn)
          carousel.appendChild(nextBtn)
          carousel.appendChild(dotsWrap)
        }
        node.appendChild(carousel)

        return node
      }

      static value(node: HTMLElement): Array<{ url: string; width: number; height: number; publicId: string }> {
        try {
          return JSON.parse(node.dataset.carouselImages || '[]')
        } catch {
          return []
        }
      }
    }
    Quill.register(CarouselBlot)
    
    quillInstance = new Quill(editorContainer, {
      theme: 'snow',
      placeholder: 'Text',
      formats: ['bold', 'header', 'link', 'image', 'cloudinary-video', 'divider', 'sf-carousel'],
      modules: {
        toolbar: false,
        clipboard: {
          matchVisual: false
        }
      }
    })
    
    // Listen for text changes to trigger auto-save
    quillInstance.on('text-change', () => {
      scheduleAutoSave()
      // The delete-overlay button's position is computed from
      // deleteOverlay.element.offsetTop/offsetLeft directly in the markup.
      // Svelte only re-evaluates that on reactive invalidation, not on
      // arbitrary Quill DOM mutations — so if content shifts (e.g. a
      // paragraph break is added above an image/carousel), the button
      // would stay at its old coordinates. Reassigning forces Svelte to
      // recompute the position against the element's current layout.
      if (deleteOverlay) {
        deleteOverlay = { ...deleteOverlay }
      }
    })

    // Listen for selection changes to update toolbar active states
    quillInstance.on('selection-change', (range: any) => {
      if (range) {
        updateToolbarActiveStates()
      } else {
        // Quill lost focus — reset states without calling getFormat()
        // (getFormat() with no args calls getSelection(true) which refocuses Quill)
        isBoldActive = false
        isHeadingActive = false
        isLinkActive = false
      }
    })
  }

  function startPeriodicAutoSave() {
    if (periodicAutoSaveTimer) clearInterval(periodicAutoSaveTimer)
    periodicAutoSaveTimer = setInterval(async () => {
      if ($editingStory.isDirty && $editingStory.id) {
        await saveToDatabase()
        editingStory.markSaved()
      }
    }, 30000) // Every 30 seconds
  }

  function stopPeriodicAutoSave() {
    if (periodicAutoSaveTimer) {
      clearInterval(periodicAutoSaveTimer)
      periodicAutoSaveTimer = null
    }
  }

  function startLockRefreshTimer(storyId: string) {
    if (lockRefreshTimer) clearInterval(lockRefreshTimer)
    lockRefreshTimer = setInterval(async () => {
      if ($session) {
        await refreshLock(storyId, $session.name)
      }
    }, LOCK_REFRESH_INTERVAL)
  }

  function clearLockRefreshTimer() {
    if (lockRefreshTimer) {
      clearInterval(lockRefreshTimer)
      lockRefreshTimer = null
    }
  }

  function handleViewportResize() {
    if (!window.visualViewport) return
    
    const viewport = window.visualViewport
    const windowHeight = window.innerHeight
    const viewportHeight = viewport.height
    
    const heightDiff = windowHeight - viewportHeight
    isKeyboardVisible = heightDiff > 100
    keyboardHeight = isKeyboardVisible ? heightDiff : 0
    
    if (isKeyboardVisible) {
      toolbarBottomPosition = windowHeight - viewport.height - viewport.offsetTop
    } else {
      toolbarBottomPosition = 0
    }
  }

  onMount(async () => {
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', handleViewportResize)
      window.visualViewport.addEventListener('scroll', handleViewportResize)
    }
    
    // Start periodic auto-save
    startPeriodicAutoSave()
  })

  onDestroy(() => {
    if (autoSaveTimer) clearTimeout(autoSaveTimer)
    stopPeriodicAutoSave()
    clearLockRefreshTimer()
    if (cleanupPlyr) { cleanupPlyr(); cleanupPlyr = null }
    stopVideoControlsObserver()
    
    if (window.visualViewport) {
      window.visualViewport.removeEventListener('resize', handleViewportResize)
      window.visualViewport.removeEventListener('scroll', handleViewportResize)
    }
    
    if (quillInstance) {
      quillInstance = null
    }
  })

  function getEditorHtml(): string {
    if (!quillInstance) return ''
    const html = quillInstance.root.innerHTML
    // Quill uses <p><br></p> for empty — treat as empty
    if (html === '<p><br></p>' || html === '<p></p>') return ''
    // Strip any Plyr DOM wrappers so only clean video HTML is saved
    return stripPlyrMarkup(html)
  }

  function getWordCount(): number {
    let text = title + ' '
    if (quillInstance) {
      text += quillInstance.getText()
    }
    const words = text.trim().split(/\s+/).filter((w: string) => w.length > 0)
    return words.length
  }

  function scheduleAutoSave() {
    if (autoSaveTimer) clearTimeout(autoSaveTimer)
    autoSaveTimer = setTimeout(saveToDatabase, AUTOSAVE_DELAY)
    saveToLocalStorage()
  }

  function saveToLocalStorage() {
    if (!$session) return
    const key = `draft_${$session.courseId}_${$editingStory.id || 'new'}`
    const data = {
      title,
      contentHtml: getEditorHtml(),
      savedAt: Date.now()
    }
    localStorage.setItem(key, JSON.stringify(data))
  }

  async function saveToDatabase(): Promise<string | null> {
    if (!$session || !title.trim()) return null
    saving = true

    const contentHtml = getEditorHtml()
    const storyData = {
      title,
      summary: '',
      content: { html: contentHtml },
      publicationName: $session.publicationName || 'Unassigned'
    }

    let storyId: string | null = $editingStory.id || null

    try {
      if ($editingStory.id) {
        const result = await updateStory($editingStory.id, storyData)
        if (result.error) throw new Error(result.error)
        storyId = $editingStory.id
      } else {
        const result = await createStory({
          courseId: $session.courseId,
          publicationName: $session.publicationName || 'Unassigned',
          authorName: $session.name,
          title,
          summary: '',
          content: { html: contentHtml },
          status: 'draft'
        })
        if (result.error) throw new Error(result.error)
        if (result.data) {
          storyId = result.data.id
          editingStory.update(s => ({ ...s, id: result.data!.id }))
        }
      }
      lastSavedTime = Date.now()
      editingStory.markSaved()
    } catch (err) {
      console.error('Save failed:', err)
      saving = false
      return null
    }
    saving = false
    return storyId
  }

  async function handleInlineImageUpload(event: Event) {
    const input = event.target as HTMLInputElement
    if (!input.files?.length || !quillInstance) return

    const file = input.files[0]

    // Check file type
    if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
      showNotification('error', 'Image must be JPG, PNG, or WebP.')
      input.value = ''
      return
    }

    // Check file size limit
    if (file.size > MAX_IMAGE_FILE_SIZE) {
      showNotification('error', 'Image is too big. Reduce to max 10MB and try again.')
      input.value = ''
      return
    }

    uploadingImage = true

    try {
      // Compress image before upload
      const compressedFile = await compressImage(file)
      const result = await uploadImage(compressedFile)

      if (result.error) {
        showNotification('error', 'Upload failed. Please try again.')
        uploadingImage = false
        input.value = ''
        return
      }

      if (result.url) {
        const range = quillInstance.getSelection(true)
        quillInstance.insertEmbed(range.index, 'image', getOptimizedUrl(result.url))
        // Insert a new paragraph after the image and move cursor to it
        quillInstance.insertText(range.index + 1, '\n')
        quillInstance.setSelection(range.index + 2)
        scheduleAutoSave()
      }
    } catch (err) {
      console.error('Image upload error:', err)
      showNotification('error', 'Upload failed. Please try again.')
    } finally {
      uploadingImage = false
      input.value = ''
    }
  }

  async function handleCarouselUpload(event: Event) {
    const input = event.target as HTMLInputElement
    const files = input.files ? Array.from(input.files) : []
    if (!files.length || !quillInstance) return

    // Reject the whole selection if over the max — no partial/truncated carousels
    if (files.length > MAX_CAROUSEL_IMAGES) {
      showNotification('error', `Sorry, ${MAX_CAROUSEL_IMAGES} images max. Try again.`, 3000)
      input.value = ''
      return
    }

    // Validate every file before uploading any of them
    for (const file of files) {
      if (!ALLOWED_IMAGE_TYPES.includes(file.type)) {
        showNotification('error', 'Images must be JPG, PNG, or WebP.')
        input.value = ''
        return
      }
      if (file.size > MAX_IMAGE_FILE_SIZE) {
        showNotification('error', 'One or more images are too big. Max 10MB each.')
        input.value = ''
        return
      }
    }

    uploadingCarousel = true
    carouselUploadProgress = { current: 0, total: files.length }

    try {
      const uploaded: Array<{ url: string; width: number; height: number; publicId: string }> = []

      for (let i = 0; i < files.length; i++) {
        const compressedFile = await compressImage(files[i])
        const result = await uploadImage(compressedFile)

        if (result.error || !result.url) {
          showNotification('error', 'Upload failed. Please try again.')
          uploadingCarousel = false
          carouselUploadProgress = null
          input.value = ''
          return
        }

        uploaded.push({
          url: result.url,
          width: result.width,
          height: result.height,
          publicId: result.publicId
        })
        carouselUploadProgress = { current: i + 1, total: files.length }
      }

      const range = quillInstance.getSelection(true)
      quillInstance.insertEmbed(range.index, 'sf-carousel', uploaded)
      quillInstance.insertText(range.index + 1, '\n')
      quillInstance.setSelection(range.index + 2)
      scheduleAutoSave()
    } catch (err) {
      console.error('Carousel upload error:', err)
      showNotification('error', 'Upload failed. Please try again.')
    } finally {
      uploadingCarousel = false
      carouselUploadProgress = null
      input.value = ''
    }
  }

  async function handleVideoUpload(event: Event) {
    const input = event.target as HTMLInputElement
    if (!input.files?.length || !quillInstance) return

    const file = input.files[0]
    
    // Check file type
    if (!ALLOWED_VIDEO_TYPES.includes(file.type)) {
      showNotification('error', 'Video must be MP4 or WebM.')
      input.value = ''
      return
    }
    
    // Check file size (100MB limit on free Cloudinary plan)
    if (file.size > 100 * 1024 * 1024) {
      showNotification('error', 'Video must be under 100MB')
      input.value = ''
      return
    }
    
    uploadingVideo = true
    videoUploadProgress = 0
    videoUploadError = null
    currentVideoFile = file
    
    try {
      // Get current cursor position before we insert anything
      const range = quillInstance.getSelection(true)
      
      // Insert a placeholder at the cursor position
      const placeholderId = `video-placeholder-${Date.now()}`
      quillInstance.insertEmbed(range.index, 'cloudinary-video', placeholderId)
      quillInstance.setSelection(range.index + 1)
      
      // Upload with progress tracking
      const result = await uploadVideoChunked(
        file,
        (progress) => {
          videoUploadProgress = progress
        },
        videoUploadState
      )
      
      if (result.error) {
        // Store error state for retry
        videoUploadError = {
          placeholderId,
          message: result.error
        }
        // Keep placeholder visible for retry
      } else if (result.url) {
        // Replace the placeholder with the actual video URL
        const placeholderNode = quillInstance.root.querySelector(`[data-video-url="${placeholderId}"]`)
        if (placeholderNode) {
          const video = placeholderNode.querySelector('video')
          
          // Update the dataset to the real URL
          placeholderNode.dataset.videoUrl = result.url
          
          // Create source element if it doesn't exist
          let sourceElement = placeholderNode.querySelector('source')
          if (!sourceElement && video) {
            sourceElement = document.createElement('source')
            sourceElement.setAttribute('type', 'video/mp4')
            video.appendChild(sourceElement)
          }
          
          // Update the source URL
          if (sourceElement) {
            sourceElement.setAttribute('src', getOptimizedVideoUrl(result.url))
          }
          
          // Initialize Plyr on just this video
          if (video) {
            await tick()
            const Plyr = (await import('plyr')).default
            try {
              const player = new Plyr(video, {
                controls: ['play-large', 'play', 'progress', 'current-time', 'mute', 'volume', 'fullscreen']
              })
              
              // Hide Plyr controls until video is ready
              const plyrWrapper = video.closest('.plyr')
              if (plyrWrapper) {
                plyrWrapper.style.opacity = '0'
                plyrWrapper.style.pointerEvents = 'none'
              }
              
              // Show when ready
              const onCanPlay = () => {
                video.style.pointerEvents = 'auto'
                video.classList.remove('opacity-0')
                video.classList.add('animate-fade-in')
                if (plyrWrapper) {
                  plyrWrapper.style.opacity = '1'
                  plyrWrapper.style.pointerEvents = 'auto'
                }
                video.removeEventListener('canplay', onCanPlay)
              }
              
              video.addEventListener('canplay', onCanPlay)
              video.addEventListener('error', onCanPlay, { once: true })
            } catch (err) {
              console.error('[Plyr] Failed to initialize:', err)
            }
          }
        }
        
        videoUploadError = null
        scheduleAutoSave()
      }
    } catch (err) {
      console.error('Video upload error:', err)
      videoUploadError = {
        placeholderId: `video-placeholder-${Date.now()}`,
        message: 'Upload failed'
      }
    } finally {
      uploadingVideo = false
      input.value = ''
    }
  }

  async function retryVideoUpload(placeholderId: string) {
    if (!videoUploadError || !quillInstance || !currentVideoFile) return
    
    uploadingVideo = true
    videoUploadProgress = 0
    
    try {
      // Find the placeholder node
      const placeholderNode = quillInstance.root.querySelector(`[data-video-url="${placeholderId}"]`)
      if (!placeholderNode) return
      
      // Retry upload with stored file and existing state
      const result = await uploadVideoChunked(
        currentVideoFile,
        (progress) => {
          videoUploadProgress = progress
        },
        videoUploadState
      )
      
      if (result.error) {
        videoUploadError = {
          placeholderId,
          message: result.error
        }
      } else if (result.url) {
        const video = placeholderNode.querySelector('video')
        placeholderNode.dataset.videoUrl = result.url
        
        let sourceElement = placeholderNode.querySelector('source')
        if (!sourceElement && video) {
          sourceElement = document.createElement('source')
          sourceElement.setAttribute('type', 'video/mp4')
          video.appendChild(sourceElement)
        }
        
        if (sourceElement) {
          sourceElement.setAttribute('src', getOptimizedVideoUrl(result.url))
        }
        
        if (video) {
          await tick()
          const Plyr = (await import('plyr')).default
          try {
            const player = new Plyr(video, {
              controls: ['play-large', 'play', 'progress', 'current-time', 'mute', 'volume', 'fullscreen']
            })
            
            const plyrWrapper = video.closest('.plyr')
            if (plyrWrapper) {
              plyrWrapper.style.opacity = '0'
              plyrWrapper.style.pointerEvents = 'none'
            }
            
            const onCanPlay = () => {
              video.style.pointerEvents = 'auto'
              video.classList.remove('opacity-0')
              video.classList.add('animate-fade-in')
              if (plyrWrapper) {
                plyrWrapper.style.opacity = '1'
                plyrWrapper.style.pointerEvents = 'auto'
              }
              video.removeEventListener('canplay', onCanPlay)
            }
            
            video.addEventListener('canplay', onCanPlay)
            video.addEventListener('error', onCanPlay, { once: true })
          } catch (err) {
            console.error('[Plyr] Failed to initialize:', err)
          }
        }
        
        videoUploadError = null
        scheduleAutoSave()
      }
    } catch (err) {
      console.error('Retry error:', err)
      videoUploadError = {
        placeholderId,
        message: 'Retry failed'
      }
    } finally {
      uploadingVideo = false
    }
  }

  function cancelVideoUpload(placeholderId: string) {
    if (!quillInstance) return
    const toDelete = quillInstance.root.querySelector(`[data-video-url="${placeholderId}"]`)
    if (toDelete) {
      toDelete.remove()
    }
    videoUploadError = null
    uploadingVideo = false
    videoUploadProgress = 0
    currentVideoFile = null
  }

  // Bottom toolbar formatting functions
  function toggleMediaDropdown(event: Event) {
    event.stopPropagation()
    showMediaDropdown = !showMediaDropdown
  }

  function selectImage(event: Event) {
    event.preventDefault()
    imageFileInput.click()
    showMediaDropdown = false
  }

  function selectVideo(event: Event) {
    event.preventDefault()
    videoFileInput.click()
    showMediaDropdown = false
  }

  function selectCarousel(event: Event) {
    event.preventDefault()
    carouselFileInput.click()
    showMediaDropdown = false
  }

  function updateToolbarActiveStates() {
    if (!quillInstance) {
      isBoldActive = false
      isHeadingActive = false
      isLinkActive = false
      return
    }
    
    const format = quillInstance.getFormat()
    isBoldActive = !!format.bold
    isHeadingActive = format.header === 2
    isLinkActive = !!format.link
  }

  function toggleBold() {
    if (!quillInstance) return
    const format = quillInstance.getFormat()
    quillInstance.format('bold', !format.bold)
    updateToolbarActiveStates()
  }

  function toggleHeading() {
    if (!quillInstance) return
    const format = quillInstance.getFormat()
    quillInstance.format('header', format.header === 2 ? false : 2)
    updateToolbarActiveStates()
  }

  function openLinkModal() {
    if (!quillInstance) return
    const range = quillInstance.getSelection()
    if (range && range.length > 0) {
      linkInitialText = quillInstance.getText(range.index, range.length)
    } else {
      linkInitialText = ''
    }
    showLinkModal = true
  }

  function handleLinkAdd(event: CustomEvent<{ text: string; url: string }>) {
    if (!quillInstance) return
    const { text, url } = event.detail
    const range = quillInstance.getSelection(true)
    
    if (range.length > 0) {
      // Replace selected text with link
      quillInstance.deleteText(range.index, range.length)
    }
    quillInstance.insertText(range.index, text, 'link', url)
    quillInstance.setSelection(range.index + text.length)
    showLinkModal = false
    updateToolbarActiveStates()
    scheduleAutoSave()
  }

  function handleMediaClick(e: MouseEvent) {
    const target = e.target as HTMLElement

    // Carousels: tap anywhere on the carousel toggles a delete overlay for
    // the whole block (no per-image editing — delete-and-redo only).
    // Checked before the generic <img> case since carousel slides contain
    // <img> tags too.
    const carouselWrapper = target.closest('.sf-carousel-wrapper') as HTMLElement
    if (carouselWrapper && carouselWrapper.closest('.ql-editor')) {
      e.preventDefault()
      deleteOverlay = {
        type: 'carousel',
        element: carouselWrapper
      }
      return
    }

    const img = target.closest('img') as HTMLImageElement

    // Images: click toggles a delete overlay positioned over the image.
    // Videos: handled separately — their delete (×) button is synced to
    // Plyr's own control visibility via videoWrappersWithControls, so
    // clicking the video is left free to control Plyr playback.
    if (img && img.closest('.ql-editor')) {
      e.preventDefault()
      deleteOverlay = {
        type: 'image',
        element: img
      }
    }
  }

  function deleteMedia() {
    if (!deleteOverlay || !quillInstance) return

    const element = deleteOverlay.element
    const blot = quillInstance.constructor.find(element)
    if (blot) {
      blot.remove()
      scheduleAutoSave()
    }
    deleteOverlay = null
  }

  function insertSeparator() {
    if (!quillInstance) return
    const range = quillInstance.getSelection(true)
    quillInstance.insertText(range.index, '\n')
    quillInstance.insertEmbed(range.index + 1, 'divider', true)
    quillInstance.setSelection(range.index + 2)
    scheduleAutoSave()
  }

  function openPreview() {
    const html = getEditorHtml()
    previewDrawerOpen.set(true)
  }

  function togglePublishToolbar() {
    showPublishToolbar = !showPublishToolbar
  }

  async function handlePublish() {
    if (!canPublish) return
    
    const storyId = await saveToDatabase()
    
    if (!storyId) {
      showNotification('error', 'Failed to save story')
      return
    }
    
    const result = await publishStory(storyId)
    if (result.error) {
      showNotification('error', 'Failed to publish')
      return
    }
    
    if ($session) {
      await logActivity(
        $session.courseId,
        $session.publicationName,
        'published',
        $session.name,
        storyId,
        title
      )
    }
    
    showNotification('success', 'Published!')
    await releaseAndClose()
  }

  async function handleSaveChanges() {
    const storyId = await saveToDatabase()
    
    if (!storyId) {
      showNotification('error', 'Failed to save')
      return
    }
    
    if ($session && isEditingExisting) {
      await logActivity(
        $session.courseId,
        $session.publicationName,
        'edited',
        $session.name,
        storyId,
        title
      )
    }
    
    showNotification('success', 'Changes saved!')
    await releaseAndClose()
  }

  async function releaseAndClose() {
    if ($editingStory.id && !isLocked) {
      await releaseLock($editingStory.id)
    }
    clearLockRefreshTimer()
    
    // Destroy Quill instance
    if (quillInstance) {
      quillInstance = null
    }
    
    editingStory.reset()
    writeDrawerOpen.set(false)
    showPublishToolbar = false
    showSaveToolbar = false
  }

  function toggleSaveToolbar() {
    showSaveToolbar = !showSaveToolbar
  }

  async function closeDrawer() {
    if ($editingStory.isDirty && !isLocked) {
      if (!confirm('You have unsaved changes. Discard them?')) return
    }
    await releaseAndClose()
  }

  function handleLockGoBack() {
    if (quillInstance) {
      quillInstance = null
    }
    editingStory.reset()
    writeDrawerOpen.set(false)
  }

  function formatTimeAgo(timestamp: number | null): string {
    if (!timestamp) return ''
    const seconds = Math.floor((Date.now() - timestamp) / 1000)
    if (seconds < 60) return 'Saved'
    const minutes = Math.floor(seconds / 60)
    if (minutes < 60) return `Saved ${minutes}m ago`
    const hours = Math.floor(minutes / 60)
    return `Saved ${hours}h ago`
  }

  function hexToFilter(hex: string): string {
    const colorFilters: Record<string, string> = {
      '5422b0': 'invert(14%) sepia(95%) saturate(3500%) hue-rotate(256deg) brightness(75%) contrast(90%)',
      '02441f': 'invert(25%) sepia(100%) saturate(1500%) hue-rotate(120deg) brightness(40%) contrast(100%)',
      '004269': 'invert(20%) sepia(100%) saturate(2000%) hue-rotate(200deg) brightness(50%) contrast(95%)',
      '935D00': 'invert(35%) sepia(90%) saturate(1200%) hue-rotate(30deg) brightness(70%) contrast(85%)',
      '801c00': 'invert(25%) sepia(100%) saturate(2500%) hue-rotate(10deg) brightness(50%) contrast(100%)',
      'ab0000': 'invert(20%) sepia(100%) saturate(3000%) hue-rotate(0deg) brightness(50%) contrast(100%)',
      '333333': 'invert(18%) sepia(0%) saturate(0%) hue-rotate(0deg) brightness(45%) contrast(90%)'
    }
    
    const cleanHex = hex.replace('#', '').toLowerCase()
    return colorFilters[cleanHex] || 'invert(14%) sepia(95%) saturate(3500%) hue-rotate(256deg) brightness(75%) contrast(90%)'
  }

  // Reactive word count
  $: wordCount = getWordCount()
</script>

{#if $writeDrawerOpen}
   <div
     class="fixed bottom-0 left-1/2 -translate-x-1/2 max-w-[480px] w-full z-50 bg-white flex flex-col h-svh"
     transition:fly={{ y: '100%', duration: 300 }}
     style="--selection-color: #{$teamColors.secondary};"
     on:click={() => { if (showMediaDropdown) showMediaDropdown = false }}
   >
    <!-- Header -->
    <header class="flex items-center justify-between px-4 py-3 shrink-0 border-b border-[#efefef] relative">
      <button
        on:click={closeDrawer}
        class="w-8 h-8 rounded-full bg-[#efefef] flex items-center justify-center"
        aria-label="Close"
      >
        <img
          src="/icons/icon-close.svg"
          alt=""
          class="w-4 h-4"
          style="filter: invert(47%) sepia(0%) saturate(0%) hue-rotate(0deg) brightness(55%) contrast(92%);"
        />
      </button>
      
      <div class="flex items-center justify-between gap-2 text-sm text-[#777777]">
        <div class="flex items-center gap-2">
          {#if uploadingImage}
            <span>Uploading image</span>
          {:else if uploadingCarousel}
            <span>Uploading images <span class="tabular-nums">{carouselUploadProgress?.current || 0}/{carouselUploadProgress?.total || 0}</span></span>
          {:else if uploadingVideo}
            <span>Uploading video <span class="tabular-nums">{videoUploadProgress}%</span></span>
          {:else if saving}
            <span>Saving</span>
          {:else if lastSavedTime}
            <span>{formatTimeAgo(lastSavedTime)}</span>
          {/if}
        </div>
        {#if (uploadingImage || uploadingCarousel || saving) && !uploadingVideo}
          <svg class="w-4 h-4 animate-spin" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
            <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
            <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
          </svg>
        {/if}
      </div>
      
      <!-- Progress bar for video upload -->
      {#if uploadingVideo}
        <div
          class="absolute bottom-0 left-0 h-0.5 transition-all duration-200 ease-out"
          style="width: {videoUploadProgress}%; background-color: #{$teamColors.primary};"
        ></div>
      {/if}
      </header>

      <!-- Content -->
    <main 
      class="flex-1 px-4 overflow-y-auto pb-4"
      style={isKeyboardVisible ? `padding-bottom: 80px;` : ''}
    >
      <!-- Title Input -->
      <div class="bg-white -mx-4 px-4 py-4 pt-5">
        <textarea
          bind:value={title}
          on:input={() => scheduleAutoSave()}
          placeholder="Title"
          class="title-input w-full text-2xl font-semibold text-[#333333] outline-none placeholder:text-[#999999] resize-none overflow-hidden"
          rows="1"
          maxlength="200"
          on:input={(e) => {
            const target = e.currentTarget;
            target.style.height = 'auto';
            target.style.height = target.scrollHeight + 'px';
          }}
        ></textarea>
      </div>

      <div class="pt-0 relative">

        <!-- Quill Editor -->
         <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
         <div
           bind:this={editorContainer}
           class="editor-content relative text-[1.0625rem] text-[#333333] leading-relaxed -mt-2"
           on:click={(e) => {
             handleMediaClick(e)
             if (quillInstance) quillInstance.focus()
           }}
         ></div>

         <!-- Media Delete Button (image) -->
         {#if deleteOverlay}
           <button
             on:click={deleteMedia}
             class="absolute w-8 h-8 rounded-full flex items-center justify-center z-50"
             style="top: {deleteOverlay.element.offsetTop + 16}px; left: {deleteOverlay.element.offsetLeft + deleteOverlay.element.offsetWidth - 46}px; background-color: #777777;"
             aria-label="Delete {deleteOverlay.type}"
           >
             <img src="/icons/icon-close.svg" alt="" class="w-4 h-4 invert" />
           </button>
         {/if}

         <!-- Media Delete Buttons (video) — shown in sync with Plyr controls visibility -->
         {#each videoWrappersWithControls as wrapper (wrapper)}
           <button
             on:click|stopPropagation={() => deleteVideo(wrapper)}
             class="absolute w-8 h-8 rounded-full flex items-center justify-center z-50 transition-opacity"
             style="top: {wrapper.offsetTop + 10}px; left: {wrapper.offsetLeft + wrapper.offsetWidth - 42}px; background-color: #777777;"
             aria-label="Delete video"
           >
             <img src="/icons/icon-close.svg" alt="" class="w-4 h-4 invert" />
           </button>
         {/each}

         <!-- Video Upload Error/Retry Card -->
         {#if videoUploadError}
           <div class="absolute inset-0 flex items-center justify-center bg-black/20 rounded-lg z-40">
             <div class="bg-white rounded-lg p-6 max-w-xs mx-4 shadow-lg">
               <div class="mb-4">
                 <h3 class="font-semibold text-[#333333] mb-1">Upload failed</h3>
                 <p class="text-sm text-[#666666]">{videoUploadError.message}</p>
               </div>
               <div class="flex gap-2">
                 <button
                   on:click={() => retryVideoUpload(videoUploadError.placeholderId)}
                   class="flex-1 px-4 py-2 rounded-lg font-medium text-white transition-all"
                   style="background-color: #{$teamColors.primary};"
                   disabled={uploadingVideo}
                 >
                   {uploadingVideo ? 'Retrying...' : 'Retry'}
                 </button>
                 <button
                   on:click={() => cancelVideoUpload(videoUploadError.placeholderId)}
                   class="flex-1 px-4 py-2 rounded-lg font-medium text-[#666666] bg-[#f0f0f0] hover:bg-[#e0e0e0] transition-all"
                 >
                   Cancel
                 </button>
               </div>
             </div>
           </div>
         {/if}
      </div>

      <!-- Word Count -->
      {#if wordCount > 0}
        <div class="text-sm text-[#777777] mt-2 text-right">
          {wordCount} {wordCount === 1 ? 'word' : 'words'}
        </div>
      {/if}
    </main>

    <!-- Bottom Toolbar Wrapper -->
    <div 
      class="toolbar-wrapper shrink-0 bg-white max-w-[480px] w-full"
      class:fixed={isKeyboardVisible}
      class:z-[60]={isKeyboardVisible}
      style={isKeyboardVisible ? `left: 50%; transform: translateX(-50%); bottom: ${toolbarBottomPosition}px;` : ''}
    >
      <!-- Publish Toolbar -->
      {#if showPublishToolbar}
        <div class="px-4 pb-2" transition:fly={{ y: 20, duration: 150 }}>
          <div class="flex items-center gap-3 rounded-full px-4 py-2 w-fit ml-auto" style="background-color: #{$teamColors.primary};">
            <button
              on:click={() => showPublishToolbar = false}
              class="w-6 h-6 bg-white rounded-full flex items-center justify-center"
              aria-label="Cancel"
            >
              <img src="/icons/icon-close.svg" alt="" class="w-3 h-3" style="filter: invert(14%) sepia(95%) saturate(3500%) hue-rotate(256deg) brightness(75%) contrast(90%);" />
            </button>
            <button
              on:click={handlePublish}
              disabled={!canPublish}
              class="text-white font-medium disabled:opacity-50"
            >
              Publish Now?
            </button>
          </div>
        </div>
      {/if}

      <!-- Save Changes Toolbar -->
      {#if showSaveToolbar}
        <div class="px-4 pb-2" transition:fly={{ y: 20, duration: 150 }}>
          <div class="flex items-center gap-3 rounded-full px-4 py-2 w-fit ml-auto" style="background-color: #{$teamColors.primary};">
            <button
              on:click={() => showSaveToolbar = false}
              class="w-6 h-6 bg-white rounded-full flex items-center justify-center"
              aria-label="Cancel"
            >
              <img src="/icons/icon-close.svg" alt="" class="w-3 h-3" style="filter: invert(14%) sepia(95%) saturate(3500%) hue-rotate(256deg) brightness(75%) contrast(90%);" />
            </button>
            <button
              on:click={handleSaveChanges}
              disabled={!title.trim()}
              class="text-white font-medium disabled:opacity-50"
            >
              Save Changes?
            </button>
          </div>
        </div>
      {/if}

      <!-- Toolbar -->
      <footer class="border-t border-[#efefef] px-4 py-3 bg-white">
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2">
          <!-- Add Media Button with Dropdown -->
          <div class="relative">
            <button
              on:click={toggleMediaDropdown}
              class="toolbar-icon-btn p-1.5 transition-all relative"
              aria-label="Add media"
              disabled={uploadingImage || uploadingVideo || uploadingCarousel}
            >
              <img
                src="/icons/icon-add-fill.svg"
                alt=""
                class="w-9 h-9 transition-all"
                class:animate-pulse={uploadingImage || uploadingVideo || uploadingCarousel}
                style="filter: brightness(0) saturate(100%) invert(14%) sepia(95%) saturate(3500%) hue-rotate(256deg) brightness(75%) contrast(90%);"
              />
            </button>
            <!-- Media Dropdown Menu -->
            {#if showMediaDropdown}
              <div class="media-dropdown absolute bottom-full left-0 mb-1 w-36 bg-white border border-[#ddd] rounded-lg shadow-lg z-50 overflow-hidden" on:click|stopPropagation>
                <button
                  on:click={selectImage}
                  class="dropdown-item w-full text-left px-3 py-3 hover:bg-[#f5f5f5] flex items-center gap-3 text-base font-medium text-[#333]"
                  aria-label="Upload image"
                >
                  <img src="/icons/icon-image.svg" alt="" class="w-6 h-6 shrink-0" style="filter: invert(47%) sepia(0%) saturate(0%) hue-rotate(0deg) brightness(55%) contrast(92%);" />
                  <span>Image</span>
                </button>
                <button
                  on:click={selectVideo}
                  class="dropdown-item w-full text-left px-3 py-3 hover:bg-[#f5f5f5] flex items-center gap-3 text-base font-medium text-[#333] border-t border-[#eee]"
                  aria-label="Upload video"
                >
                  <img src="/icons/icon-video.svg" alt="" class="w-6 h-6 shrink-0" style="filter: invert(47%) sepia(0%) saturate(0%) hue-rotate(0deg) brightness(55%) contrast(92%);" />
                  <span>Video</span>
                </button>
                <button
                  on:click={selectCarousel}
                  class="dropdown-item w-full text-left px-3 py-3 hover:bg-[#f5f5f5] flex items-center gap-3 text-base font-medium text-[#333] border-t border-[#eee]"
                  aria-label="Upload image carousel"
                >
                  <img src="/icons/icon-carousel.svg" alt="" class="w-6 h-6 shrink-0" style="filter: invert(47%) sepia(0%) saturate(0%) hue-rotate(0deg) brightness(55%) contrast(92%);" />
                  <span>Carousel</span>
                </button>
              </div>
            {/if}
          </div>

          <!-- Text Formatting Buttons -->
          <button
            on:click={toggleBold}
            class="toolbar-icon-btn p-1.5 transition-all"
            aria-label="Bold text"
          >
            <img
              src="/icons/icon-bold.svg"
              alt=""
              class="w-7 h-7 transition-all"
              style="filter: {isBoldActive ? 'invert(14%) sepia(95%) saturate(3500%) hue-rotate(256deg) brightness(75%) contrast(90%) drop-shadow(0.5px 0 0 rgba(84, 34, 176, 0.6)) drop-shadow(-0.5px 0 0 rgba(84, 34, 176, 0.6)) drop-shadow(0 0.5px 0 rgba(84, 34, 176, 0.6)) drop-shadow(0 -0.5px 0 rgba(84, 34, 176, 0.6))' : 'invert(47%) sepia(0%) saturate(0%) hue-rotate(0deg) brightness(55%) contrast(92%);'};"
            />
          </button>
          <button
            on:click={toggleHeading}
            class="toolbar-icon-btn p-1.5 transition-all"
            aria-label="Add subhead"
          >
            <img
              src="/icons/icon-heading.svg"
              alt=""
              class="w-7 h-7 transition-all"
              style="filter: {isHeadingActive ? 'invert(14%) sepia(95%) saturate(3500%) hue-rotate(256deg) brightness(75%) contrast(90%) drop-shadow(0.5px 0 0 rgba(84, 34, 176, 0.6)) drop-shadow(-0.5px 0 0 rgba(84, 34, 176, 0.6)) drop-shadow(0 0.5px 0 rgba(84, 34, 176, 0.6)) drop-shadow(0 -0.5px 0 rgba(84, 34, 176, 0.6))' : 'invert(47%) sepia(0%) saturate(0%) hue-rotate(0deg) brightness(55%) contrast(92%);'};"
            />
          </button>
          <button
            on:click={openLinkModal}
            class="toolbar-icon-btn p-1.5 transition-all"
            aria-label="Add link"
          >
            <img
              src="/icons/icon-link.svg"
              alt=""
              class="w-7 h-7 transition-all"
              style="filter: {isLinkActive ? 'invert(14%) sepia(95%) saturate(3500%) hue-rotate(256deg) brightness(75%) contrast(90%) drop-shadow(0.5px 0 0 rgba(84, 34, 176, 0.6)) drop-shadow(-0.5px 0 0 rgba(84, 34, 176, 0.6)) drop-shadow(0 0.5px 0 rgba(84, 34, 176, 0.6)) drop-shadow(0 -0.5px 0 rgba(84, 34, 176, 0.6))' : 'invert(47%) sepia(0%) saturate(0%) hue-rotate(0deg) brightness(55%) contrast(92%);'};"
            />
          </button>
          <button on:click={insertSeparator} class="toolbar-icon-btn p-1.5" aria-label="Add separator">
            <img
              src="/icons/icon-separator.svg"
              alt=""
              class="w-7 h-7"
              style="filter: invert(47%) sepia(0%) saturate(0%) hue-rotate(0deg) brightness(55%) contrast(92%);"
            />
          </button>
          
          <!-- Hidden File Inputs -->
          <input
            bind:this={videoFileInput}
            type="file"
            accept="video/*"
            class="hidden"
            on:change={handleVideoUpload}
          />
          <input
            bind:this={imageFileInput}
            type="file"
            accept="image/*"
            class="hidden"
            on:change={handleInlineImageUpload}
          />
          <input
            bind:this={carouselFileInput}
            type="file"
            accept="image/*"
            multiple
            class="hidden"
            on:change={handleCarouselUpload}
          />
        </div>

        <div class="w-px h-6 bg-[#999999] mx-3"></div>

        <div class="flex items-center gap-2">
          <button on:click={openPreview} class="toolbar-icon-btn p-1.5" aria-label="Preview">
            <img
              src="/icons/icon-preview.svg"
              alt=""
              class="w-7 h-7"
              style="filter: {hexToFilter($teamColors.primary)};"
            />
          </button>
          {#if isPublishedStory}
            <button
              on:click={toggleSaveToolbar}
              class="toolbar-icon-btn p-1.5 outline-none focus:outline-none"
              aria-label="Save Changes"
            >
              <img
                src={showSaveToolbar ? '/icons/icon-publish-fill.svg' : '/icons/icon-publish.svg'}
                alt=""
                class="w-7 h-7"
                style="filter: {hexToFilter($teamColors.primary)};"
              />
            </button>
          {:else}
            <button
              on:click={togglePublishToolbar}
              class="toolbar-icon-btn p-1.5 outline-none focus:outline-none"
              aria-label="Publish"
            >
              <img
                src={showPublishToolbar ? '/icons/icon-publish-fill.svg' : '/icons/icon-publish.svg'}
                alt=""
                class="w-7 h-7"
                style="filter: {hexToFilter($teamColors.primary)};"
              />
            </button>
          {/if}
        </div>
      </div>
      </footer>
    </div>

  </div>

  <!-- Preview Drawer -->
  {#if $previewDrawerOpen}
    <PreviewDrawer
      {title}
      summary=""
      contentHtml={getEditorHtml()}
    />
  {/if}

  <!-- Link Modal -->
  <LinkModal
    open={showLinkModal}
    initialText={linkInitialText}
    on:add={handleLinkAdd}
    on:close={() => showLinkModal = false}
  />

  <!-- Lock Warning Modal -->
  {#if isLocked && lockedBy}
    <LockWarning {lockedBy} on:goback={handleLockGoBack} />
  {/if}
{/if}

<style>
.tabular-nums {
  font-variant-numeric: tabular-nums;
  display: inline-block;
  min-width: 2.5ch;
}

@keyframes fadeIn {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

:global(.animate-fade-in) {
  animation: fadeIn 0.3s ease-in-out forwards;
}

/* Toolbar icon sizing fix — forces consistent px sizing across all devices/DPR */
/* Scoped to .toolbar-icon-btn only, so dropdown menu buttons are unaffected */
:global(.toolbar-wrapper .toolbar-icon-btn) {
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 44px !important;
  min-height: 44px !important;
  width: 44px !important;
  height: 44px !important;
  flex-shrink: 0;
  font-size: 16px !important;
}

:global(.toolbar-wrapper .toolbar-icon-btn img) {
  width: 24px !important;
  height: 24px !important;
  display: block;
  flex-shrink: 0;
}

:global(.toolbar-wrapper .toolbar-icon-btn:disabled) {
  opacity: 0.5;
}

/* Media dropdown menu — ensure items are fully contained, not squeezed */
:global(.media-dropdown) {
  min-width: 9rem;
}

:global(.media-dropdown .dropdown-item) {
  width: 100%;
  height: auto !important;
  min-width: 0 !important;
  min-height: 0 !important;
  box-sizing: border-box;
}

:global(.media-dropdown .dropdown-item img) {
  width: 20px !important;
  height: 20px !important;
}

  .title-input {
    word-wrap: break-word;
    overflow-wrap: break-word;
    white-space: pre-wrap;
    text-decoration: none;
    border: none;
    -webkit-appearance: none;
    -moz-appearance: none;
    appearance: none;
  }

  .title-input:focus {
    outline: none;
    border: none;
  }

  .title-input::selection {
    background-color: var(--selection-color) !important;
  }

  /* Quill editor styling — Snow theme with toolbar disabled, all chrome hidden */
  .editor-content {
    display: block;
    width: 100%;
    min-height: calc(100vh - 320px);
    border: none !important;
    outline: none !important;
    box-shadow: none !important;
  }

  .editor-content :global(.ql-container.ql-snow),
  .editor-content :global(.ql-snow),
  .editor-content :global(.ql-container),
  .editor-content :global(.ql-editor),
  .editor-content :global(.ql-editor:focus),
  .editor-content :global(.ql-editor.ql-focused) {
    border: none !important;
    border-top: none !important;
    border-right: none !important;
    border-bottom: none !important;
    border-left: none !important;
    outline: none !important;
    outline-width: 0 !important;
    box-shadow: none !important;
    background-color: transparent !important;
  }

  .editor-content :global(.ql-container) {
    height: 100%;
    border: none !important;
  }

  .editor-content :global(.ql-container::before),
  .editor-content :global(.ql-container::after) {
    display: none !important;
  }

  .editor-content :global(.ql-tooltip) {
    display: none !important;
  }

  .editor-content :global(.ql-editor) {
    padding: 0;
    font-size: 1.0625rem;
    line-height: 1.625;
    color: #333333;
    min-height: 100%;
    height: 100%;
  }

  .editor-content :global(.ql-editor.ql-blank::before) {
    color: #999999;
    font-style: normal;
    left: 0;
    right: 0;
    pointer-events: none;
  }

  .editor-content :global(.ql-editor:not(.ql-blank)::before) {
    display: none !important;
  }

  .editor-content :global(.ql-editor p) {
    margin-bottom: 0.5rem;
  }

  .editor-content :global(.ql-editor strong) {
    font-weight: 700;
  }

  .editor-content :global(.ql-editor em) {
    font-style: italic;
  }

  .editor-content :global(.ql-editor u) {
    text-decoration: underline;
  }

  .editor-content :global(.ql-editor h2) {
    font-size: 1.25rem;
    font-weight: 700;
    margin-top: 1rem;
    margin-bottom: 1rem;
  }

  .editor-content :global(.ql-editor img) {
    max-width: 100%;
    border-radius: 0.5rem;
    margin: 1rem 0;
    cursor: pointer;
  }

  .editor-content :global(.ql-editor .ql-video-wrapper) {
    margin: 1rem 0;
  }

  .editor-content :global(.ql-editor video) {
    width: 100%;
    border-radius: 0.5rem;
  }

  .editor-content :global(.plyr) {
    --plyr-color-main: #5422b0;
    border-radius: 0.5rem;
    overflow: hidden;
    background: transparent;
  }

  .editor-content :global(.plyr__video-wrapper) {
    background: transparent;
  }

  .editor-content :global(.ql-editor a) {
    text-decoration: underline;
  }

  .editor-content :global(.ql-editor hr) {
    border: none;
    border-top: 1px solid #999999;
    width: 50%;
    margin: 1.5rem auto;
  }

  .editor-content :global(*)::selection {
    background-color: var(--selection-color) !important;
  }

  /* Carousel block — static scroll-snap markup, tap anywhere to delete whole block */
  .editor-content :global(.sf-carousel-wrapper) {
    margin: 1rem 0;
    cursor: pointer;
  }

  .editor-content :global(.sf-carousel-track) {
    display: flex;
    overflow-x: auto;
    scroll-snap-type: x mandatory;
    -webkit-overflow-scrolling: touch;
    border-radius: 0.5rem;
    scrollbar-width: none;
  }

  .editor-content :global(.sf-carousel-track::-webkit-scrollbar) {
    display: none;
  }

  .editor-content :global(.sf-carousel-slide) {
    flex: 0 0 100%;
    scroll-snap-align: start;
  }

  .editor-content :global(.sf-carousel-slide img) {
    width: 100%;
    height: auto;
    display: block;
    border-radius: 0.5rem;
    margin: 0;
  }

  .editor-content :global(.sf-carousel-dots) {
    display: flex;
    justify-content: center;
    gap: 6px;
    margin-top: 0.5rem;
  }

  .editor-content :global(.sf-carousel-dot) {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #cccccc;
    border: none;
    padding: 0;
  }

  .editor-content :global(.sf-carousel-dot.active) {
    background: #5422b0;
  }

  /* Chevrons are baked into the stored markup for Preview/Reader/Share, but
     the editor keeps carousels static/inert (tap-anywhere-to-delete only) —
     hide and disable them here so they don't interfere with that gesture. */
  .editor-content :global(.sf-carousel-chevron) {
    display: none;
  }
</style>
