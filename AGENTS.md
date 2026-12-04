# StoryFlam v1.0

**Purpose:** Complete technical reference for AI agents implementing StoryFlam.  
**Audience:** Code leads, developers, AI agents  
**Status:** Deployed & actively refined  
**Last Updated:** August 2026

---

## Quick Start for AI Agents

## About the app
- **StoryFlam** is a simple, non-commercial mobile-first CMS for use by journalists during training courses. It aims to encourage collaboration, teamwork, and creativity. It is live on CloudFlare Pages at: **storyflam.pages.dev**, via GitHub.
- Built with **SvelteKit**, **Supabase**, **Quill** (rich text editor), and **Cloudinary** (media hosting).
- Deployed in training environments across Africa and beyond; actively refined based on user feedback.

### Core Workflows (Fast Reference)

**1. User Login**
- Splash screen (`src/routes/+page.svelte`)
- Step 1: Validate Course ID, Trainer ID, or Guest Editor ID → Returns `role` + `courseId`
- Step 2: Validate byline name (unique per course) → Create journalist record
- Result: Store session in localStorage, redirect to `/[courseId]/home`
- Key functions: `validateCourseId()`, `validateByline()` in `src/lib/auth.ts`

**2. Write & Publish Story**
- Click "Write" → `WriteDrawer.svelte` opens (bottom-up slide)
- Journalist must join a publication first (or story stays in drafts)
- Save as draft: Updates `stories` table with `status='draft'`
- Publish: Updates `status='published'`, adds to publication stream
- Key functions: `createStory()`, `updateStory()` in `src/lib/stories.ts`

**3. Publication Stream (Published Stories)**
- Fetch all published stories for a publication, ordered by: `is_pinned DESC`, `pin_timestamp DESC`, `created_at DESC`
- Editors can edit/delete/pin stories in stream
- Non-editors can only view
- Key functions: `getPublicationStream()` in `src/lib/stories.ts`

**4. Settings & Permissions**
- Settings page (`src/routes/[courseId]/settings/+page.svelte`)
- Journalists: Change publication, edit own published stories
- Editors: Change publication settings (colors, logo, name), manage publication members
- Trainers: Access Publications & Admin tabs, edit all stories, manage course
- Guest Editors: Access Publications tab, edit all stories (same as trainer for stories)

### Key Permission Boundaries

| User Type | Can Edit | Can Delete | Can Pin | Can Manage Publications |
|-----------|----------|-----------|--------|------------------------|
| Journalist (non-editor) | Own stories only | Own drafts only | ❌ | ❌ |
| Journalist (editor) | All publication stories | All publication stories | ✅ | ✅ (own publication) |
| Trainer | All stories | All stories | ✅ | ✅ (all publications) |
| Guest Editor | All stories | All stories | ✅ | ✅ (view only) |

**Enforcement:** Permission checks happen in component logic and story functions. No server-side API layer currently.

### Critical File Locations

| What | Where |
|------|-------|
| Session & stores | `src/lib/stores.ts` |
| Authentication | `src/lib/auth.ts` |
| Story CRUD | `src/lib/stories.ts` |
| Database setup | `src/lib/supabase.ts` |
| Types | `src/lib/types.ts` |
| Content rendering | `src/lib/content.ts` (supports Quill HTML + legacy blocks) |
| Cloudinary integration | `src/lib/cloudinary.ts` |
| Login page | `src/routes/+page.svelte` |
| Home (drafts/published) | `src/routes/[courseId]/home/+page.svelte` |
| Publication stream | `src/routes/[courseId]/stream/+page.svelte` |
| Settings | `src/routes/[courseId]/settings/+page.svelte` |
| Public share | `src/routes/share/[publicationName]/+page.svelte` |
| Main editor | `src/components/WriteDrawer.svelte` (Quill-based, ~1270 lines, with Quill editor, auto-save, lock management, media uploads) |
| Publication view | `src/components/PublicationStreamDrawer.svelte` |

### Tech Stack
- **Frontend:** SvelteKit 2.0, Tailwind CSS
- **Backend:** Supabase (PostgreSQL)
- **Rich Text Editor:** Quill 2.0.3 (HTML-based)
- **Media Hosting:** Cloudinary (images & videos)
- **Video Player:** Plyr 3.8.4
- **PDF Export:** jsPDF 3.0.4
- **Runtime:** Node.js, deployed on Cloudflare Pages

### Common Patterns for AI Agents

**Pattern 1: Fetch & Display List**
```typescript
const { data: stories, error } = await getPublicationStream(courseId, publicationName)
if (error) showNotification('error', 'Failed to load')
// Display stories with StoryCard component
```

**Pattern 2: Check Permissions**
```typescript
const canEdit = isEditor || isTrainer || isGuestEditor
if (!canEdit) return  // Exit early
// Proceed with edit
```

**Pattern 3: Update Story State**
```typescript
const { data, error } = await updateStory(storyId, { title: 'New Title' })
if (!error) editingStory.markSaved()
showNotification(error ? 'error' : 'success', error || 'Saved')
```

**Pattern 4: Subscribe to Realtime Changes**
```typescript
const subscription = supabase
  .channel('channel-name')
  .on(
    'postgres_changes',
    { event: '*', schema: 'public', table: 'stories', filter: `course_id=eq.${courseId}` },
    (payload) => {
      if (payload.new.course_id === courseId) {
        // Handle update/insert/delete
      }
    }
  )
  .subscribe()
// Cleanup: supabase.removeChannel(subscription)
```

**Pattern 5: Detect Mobile Keyboard with visualViewport**
```typescript
// Used in WriteDrawer for toolbar positioning above keyboard on mobile
function handleViewportResize() {
  if (!window.visualViewport) return
  
  const viewport = window.visualViewport
  const windowHeight = window.innerHeight
  const viewportHeight = viewport.height
  
  // Keyboard is visible when viewport height is significantly less than window height
  const heightDiff = windowHeight - viewportHeight
  isKeyboardVisible = heightDiff > 100
  keyboardHeight = isKeyboardVisible ? heightDiff : 0
}

// Call on visualViewport resize event
window.visualViewport?.addEventListener('resize', handleViewportResize)
```

---

## Table of Contents

1. [Database Schema](#database-schema)
2. [Permission Model](#permission-model)
3. [Authentication Flow](#authentication-flow)
4. [Story Management](#story-management)
5. [Lock Management](#lock-management)
6. [Activity Logging](#activity-logging)
7. [Realtime Subscriptions](#realtime-subscriptions)
8. [Rich Text Content & Quill Editor](#rich-text-content--quill-editor)
9. [State Management](#state-management)
10. [Component Architecture](#component-architecture)
11. [Component Dependency Graph](#component-dependency-graph)
12. [Error Handling](#error-handling)
13. [Export Functionality](#export-functionality)
14. [Performance Targets](#performance-targets)
15. [Cloudinary Integration](#cloudinary-integration)
16. [Known Limitations & Technical Debt](#known-limitations--technical-debt)

---

## Database Schema

### newslabs
```sql
CREATE TABLE newslabs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id TEXT UNIQUE NOT NULL,                    -- e.g., "nigeria-0126"
  trainer_id TEXT UNIQUE NOT NULL,                   -- Trainer password
  guest_editor_id TEXT UNIQUE,                       -- Optional guest editor password
  fallback_image_url TEXT,                           -- Default thumbnail for stories without images
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

CREATE UNIQUE INDEX idx_newslabs_course_id ON newslabs(course_id);
CREATE UNIQUE INDEX idx_newslabs_trainer_id ON newslabs(trainer_id);
CREATE UNIQUE INDEX idx_newslabs_guest_editor_id ON newslabs(guest_editor_id) WHERE guest_editor_id IS NOT NULL;
```

**Constraints:** `course_id` (3-20 chars, alphanumeric), `trainer_id` (8-20 chars, unique), `guest_editor_id` (optional, unique if present)

### journalists
```sql
CREATE TABLE journalists (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id TEXT NOT NULL,
  name TEXT NOT NULL,                                -- Personal name, max 30 characters
  publication_name TEXT,                            -- NULL if not in a publication yet
  is_editor BOOLEAN DEFAULT FALSE,                  -- Can edit publication settings + all stories in publication stream
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  UNIQUE(course_id, name),
  FOREIGN KEY(course_id) REFERENCES newslabs(course_id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX idx_journalists_course_name ON journalists(course_id, name);
CREATE INDEX idx_journalists_course_publication ON journalists(course_id, publication_name);
CREATE INDEX idx_journalists_course ON journalists(course_id);
```

**Constraints:** `name` (max 30, unique per course), `publication_name` (can be NULL), `is_editor` (boolean flag)

### publications
```sql
CREATE TABLE publications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id TEXT NOT NULL,
  publication_name TEXT NOT NULL,                   -- Unique per course
  primary_color TEXT DEFAULT '5422b0',              -- Hex color (dark theme)
  secondary_color TEXT DEFAULT 'f0e6f7',            -- Hex color (light contrast)
  logo_url TEXT,                                    -- Cloudinary URL, square image
  public_share_token TEXT UNIQUE,                   -- UUID for public read-only URL
  share_enabled BOOLEAN DEFAULT FALSE,              -- Toggle public sharing on/off
  team_lock BOOLEAN,                                -- Optional lock flag for publication settings
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  UNIQUE(course_id, publication_name),
  FOREIGN KEY(course_id) REFERENCES newslabs(course_id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX idx_publications_course_name ON publications(course_id, publication_name);
CREATE INDEX idx_publications_course ON publications(course_id);
CREATE UNIQUE INDEX idx_publications_share_token ON publications(public_share_token) WHERE public_share_token IS NOT NULL;
```

**Color Palettes (7 options - select one per publication):**
```javascript
export const COLOR_PALETTES = [
  { name: 'Indigo Bloom', primary: '5422b0', secondary: 'f0e6f7' },      // Default
  { name: 'Black Forest', primary: '02441f', secondary: 'f3fde7' },
  { name: 'Yale Blue', primary: '004269', secondary: 'e8f5fd' },
  { name: 'Golden Earth', primary: '935D00', secondary: 'FFF8EB' },
  { name: 'Molten Lava', primary: '801c00', secondary: 'ffedec' },
  { name: 'Inferno', primary: 'ab0000', secondary: 'ffe4e4' },
  { name: 'Graphite', primary: '333333', secondary: 'EFEFEF' }
] as const
```

### stories
```sql
CREATE TABLE stories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id TEXT NOT NULL,
  publication_name TEXT NOT NULL,                   -- Publication where story appears
  author_name TEXT NOT NULL,                        -- Creator's name
  title TEXT NOT NULL,                              -- Headline (required)
  summary TEXT,                                     -- Optional summary
  featured_image_url TEXT,                          -- Cloudinary URL
  content JSONB,                                    -- Rich text (Quill HTML or legacy blocks)
  status TEXT DEFAULT 'draft',                      -- 'draft' or 'published'
  is_pinned BOOLEAN DEFAULT FALSE,                  -- Pinned in publication stream
  pin_index INTEGER,                                -- Order for pinned stories (0=newest, 2=oldest)
  pin_timestamp TIMESTAMP,                          -- When pinned (for ordering)
  locked_by TEXT,                                   -- Current editor's name (NULL if unlocked)
  locked_at TIMESTAMP,                              -- When lock acquired
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY(course_id) REFERENCES newslabs(course_id) ON DELETE CASCADE
);

CREATE INDEX idx_stories_course_status ON stories(course_id, status);
CREATE INDEX idx_stories_course_publication_status ON stories(course_id, publication_name, status);
CREATE INDEX idx_stories_author ON stories(course_id, author_name);
CREATE INDEX idx_stories_publication_pinned ON stories(course_id, publication_name, is_pinned) WHERE is_pinned = true;
```

**Constraints:** `title` (required, non-empty), `status` ('draft' or 'published'), `content` (JSONB with Quill HTML or legacy blocks), Max 3 pinned stories per publication (enforced in app logic)

**Locking Lifecycle:**
- `locked_by = null` → Story is unlocked, multiple users can view
- `locked_by = 'journalist_name'` → Story is being edited, others see lock warning
- Release lock: Set `locked_by = null` (on save or timeout)
- Timeout: 5 minutes of inactivity (server-side enforcement)

### activity_log
```sql
CREATE TABLE activity_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id TEXT NOT NULL,
  publication_name TEXT,
  journalist_name TEXT,
  action TEXT,                                      -- 'published', 'unpublished', 'edited', 'pinned', 'unpinned', 'deleted', 'joined_publication', 'left_publication', 'promoted_editor', 'demoted_editor'
  story_id UUID,
  story_title TEXT,
  details JSONB,                                    -- Additional context as needed
  created_at TIMESTAMP DEFAULT NOW(),
  FOREIGN KEY(course_id) REFERENCES newslabs(course_id) ON DELETE CASCADE
);

CREATE INDEX idx_activity_course ON activity_log(course_id);
CREATE INDEX idx_activity_course_publication ON activity_log(course_id, publication_name);
CREATE INDEX idx_activity_created ON activity_log(created_at DESC);
```

---

## Permission Model

**Legend:** ✅ Allowed, ❌ Denied

| Action | Journalist | Editor | Trainer | Guest Editor |
|--------|-----------|--------|---------|--------------|
| View/Edit own drafts | ✅ | ✅ | N/A | N/A |
| View/Edit own published | ✅ | ✅ | N/A | N/A |
| View team stream | ✅ | ✅ | ✅ | ✅ |
| Edit stories in stream | ❌ | ✅ (own team) | ✅ (all) | ✅ (all) |
| Pin/unpin stories | ❌ | ✅ (own team) | ✅ (all) | ✅ (all) |
| Delete stories | ❌ | ✅ (own team) | ✅ (all) | ✅ (all) |
| Edit team settings | ❌ | ✅ (own team) | ✅ (all) | ❌ |
| Promote/demote editors | ❌ | ❌ | ✅ | ❌ |
| Access Teams tab | ❌ | ❌ | ✅ | ✅ |
| Access Admin tab | ❌ | ❌ | ✅ | ❌ |
| View activity log | ❌ | ❌ | ✅ | ❌ |
| Clear course | ❌ | ❌ | ✅ | ❌ |
| View public share | ✅ | ✅ | ✅ | ✅ |

**Notes:**
- "Editor" = journalist with `is_editor = true`
- "Journalist" = journalist with `is_editor = false`
- Editors only manage their own team; trainers manage all
- Guest Editor is password-based (not tied to a team)

**Permission Enforcement:**
- **Client-side:** Components check `$isTrainer`, `$isEditor`, `$isJournalist` from stores
- **Data-side:** Story functions (getDrafts, getPublicationStream, etc.) filter by `author_name` or `publication_name`
- **UI-side:** Buttons/menus conditionally render based on role

---

## Authentication Flow

### Session Storage
```javascript
// localStorage key: 'storyflam_session'
{
  courseId: "nigeria-0126",
  name: "Zainab",
  role: "journalist|trainer|guest_editor",
  publicationName: "Team Lagos" || null,
  sessionToken: "uuid",
  loginTimestamp: 1703001600000
}
```

### Session Validation Notes
- **Journalists**: Session is validated against `journalists` table during login; record created if new
- **Trainers/Guest Editors**: Session is valid on any login attempt; no ongoing server-side validation of trainer/guest editor passwords after initial validation

### Login Flow (Steps 1-2)

**Step 1: Course/Role ID Entry** (`src/routes/+page.svelte`)
1. User enters ID (Course ID, Trainer ID, or Guest Editor ID)
2. Query: Check `newslabs` for matches:
   - `course_id = input` → role = 'journalist'
   - `trainer_id = input` → role = 'trainer'
   - `guest_editor_id = input` → role = 'guest_editor'
   - `input = 'trainer'` (fallback) → role = 'trainer' (most recent course)
3. If not found → Show error
4. If found → Show check icon, display byline input

**Step 2: Byline Name Entry**
1. User enters personal byline (max 30 characters)
2. Validate: Check `journalists.name` unique in this course
3. If taken → Show error
4. If available → Show check icon
5. On submit:
   - **Journalist role:** Create journalist record if first-time, else validate existing
   - **Trainer/Guest role:** Create journalist record (trainers may join teams for demo), byline stored in session
   - Store session in localStorage
   - Redirect to `/[courseId]/home`

### Key Functions
```typescript
// src/lib/auth.ts
validateCourseId(input: string) → { success, courseId, role } | { success, error }
validateByline(courseId, name, role) → { success, isReturning } | { success, error }
createSession(courseId, name, role) → Session object
validateSession(session) → boolean (checks if journalist record still exists)
```

### Returning User (Same Device)
- localStorage contains valid session → Skip splash, redirect to home

### Returning User (Different Device)
1. Splash appears
2. Enter Course ID again
3. Enter same byline name
4. System validates (course_id, name) in journalists table
5. Redirect to home with full content preserved

---

## Story Management

### Create Story
```typescript
createStory(input: {
  courseId: string
  publicationName: string
  authorName: string
  title: string
  summary?: string
  featuredImageUrl?: string
  content?: { blocks: ContentBlock[] } | { html: string }
  status?: 'draft' | 'published'
})
```

### Update Story
```typescript
updateStory(id: string, updates: {
  title?: string
  summary?: string
  featuredImageUrl?: string
  content?: { blocks: ContentBlock[] } | { html: string }
  status?: 'draft' | 'published'
  publicationName?: string
  is_pinned?: boolean
})
```

### Fetch Queries
- `getDrafts(courseId, authorName)` → All drafts for journalist
- `getPublished(courseId, authorName)` → All published for journalist
- `getPublicationStream(courseId, publicationName)` → Published stories, ordered by pin status + timestamp + creation
- `getStory(id)` → Single story by ID
- `getPublicationInfo(courseId, publicationName)` → Publication metadata (colors, logo, name); legacy alias: `getTeamInfo()`
- `getFallbackImageUrl(courseId)` → Default fallback image for stories without featured images
- `publishStory(storyId)` → Publish a single story (sets status='published')
- `unpublishStory(storyId)` → Unpublish a story (sets status='draft', clears pins)
- `deleteStory(id)` → Delete single story
- `deleteStories(ids)` → Batch delete stories
- `pinStory(id, courseId, publicationName)` → Pin story to publication stream (max 3 per publication); oldest pinned auto-unpins
- `unpinStory(id)` → Unpin story from publication stream
- Legacy aliases: `getTeamStream()` for `getPublicationStream()`

### Pinning Stories
```typescript
// Max 3 pinned stories per publication (enforced in app)
// Order: is_pinned DESC, pin_timestamp DESC, created_at DESC
// pinStory(id, courseId, publicationName) handles auto-unpinning oldest when limit reached
// When unpinning, set is_pinned=false, pin_timestamp=null, pin_index=null
```

### Publication Join/Leave
**Join:** Update `journalists.publication_name = 'Publication Name'`
**Leave:**
- Revert all published stories back to drafts (prevent orphaning)
- Set `journalists.publication_name = null`
- Delete publication if no members remain
- Log activity

---

## Lock Management

### Overview
Story locking prevents concurrent editing conflicts. Each story can be locked by one journalist while being edited. Locks expire after 5 minutes of inactivity.

### Lock Acquisition
```typescript
const { success, error } = await acquireLock(storyId, currentUserName)
if (success) {
  // Proceed with editing
} else if (error) {
  // Show "Story is being edited by [name]" warning
}
```

**Implementation:**
- Checks current lock status via `checkLock()`
- Returns error if already locked by another user and lock is not expired
- Sets `locked_by` and `locked_at` on successful acquisition
- Client-side: Display `LockWarning.svelte` if locked by someone else

### Lock Validation
```typescript
interface LockStatus {
  isLocked: boolean        // true if locked by someone else (not expired, not self)
  lockedBy: string | null  // Name of current lock holder
  lockedAt: string | null  // ISO timestamp of lock acquisition
  isExpired: boolean       // true if lock is older than 5 minutes
  isSelf: boolean          // true if locked by current user
}

const lockStatus = await checkLock(storyId, currentUserName)
if (lockStatus.isExpired) {
  // Safe to acquire new lock
}
```

### Lock Refresh
```typescript
// Refresh lock every 60 seconds (client-side) to keep it alive during long edits
const { error } = await refreshLock(storyId, currentUserName)
```

**Implementation:**
- Updates `locked_at` timestamp without changing `locked_by`
- Ensures lock doesn't expire during active editing
- Client calls refresh every 60 seconds during editing session (see WriteDrawer.svelte for pattern)
- Server-side lock timeout is 5 minutes; client refresh keeps it fresh if editing continues

### Lock Release
```typescript
// On save or exit
const { error } = await releaseLock(storyId)
// Sets locked_by and locked_at to null
```

**When to release:**
- After saving story changes
- On component destroy (cleanup)
- On logout
- On page navigation away from editor

### Timeout Handling
- **Lock timeout:** 5 minutes (defined in `stories.ts` as `LOCK_TIMEOUT_MS`)
- **Client detection:** `isLockExpired(lockedAt)` returns true if lock is stale
- **Server enforcement:** Database checks during acquire/refresh ensure timeout is respected
- **UI feedback:** LockWarning component shows lock holder name and status

### Pattern: Auto-refresh in Editor
```typescript
let lockRefreshTimer: ReturnType<typeof setInterval> | null = null

onMount(async () => {
  // Acquire initial lock
  await acquireLock(storyId, userName)
  
  // Refresh every 3 minutes
  lockRefreshTimer = setInterval(async () => {
    await refreshLock(storyId, userName)
  }, 3 * 60 * 1000)
})

onDestroy(() => {
  clearInterval(lockRefreshTimer)
  releaseLock(storyId)
})
```

### Server-Side Lock Cleanup
**Location:** `src/hooks.server.ts`

```typescript
// Automatic cleanup runs every 10 minutes
// Removes locks older than 10 minutes (server timeout is 5 minutes)
cleanupStaleLocks() → { cleaned: number; error: string | null }
```

**When to use:**
- Automatic: Server calls `cleanupStaleLocks()` every 10 minutes on startup
- Manual: Can be called from admin panel or cron job if needed

**Implementation:**
- Runs on first server request after startup
- Updates all stories with `locked_at < NOW() - 10 minutes`
- Sets `locked_by = null, locked_at = null` on matched records
- Logs count of cleaned locks
- Prevents indefinite lock holding if client crashes

**Failsafe:** If a user crashes with a lock, the lock will auto-release after 10 minutes maximum. Client code already handles expired locks gracefully via `isLockExpired()` check.

---

## Activity Logging

### Overview
Activity log tracks all significant actions (publish, edit, pin, delete, team changes, role changes). Trainers view logs via Admin tab.

### Logging Actions
```typescript
import { logActivity } from '$lib/activity'

// After publishing story
await logActivity(
  courseId,
  publicationName,
  'published',
  journalistName,
  storyId,
  storyTitle,
  details
)

// Other actions: 'published', 'unpublished', 'edited', 'pinned', 'unpinned', 'deleted',
// 'joined_publication', 'left_publication', 'promoted_editor', 'demoted_editor'
```

### Fetching Activity Log
```typescript
const { data: entries, error } = await getActivityLog(courseId, limit = 100)
// Returns entries ordered by created_at DESC, max 100 per call
```

### ActivityLogEntry Structure
```typescript
interface ActivityLogEntry {
  id: string
  course_id: string
  publication_name: string | null
  journalist_name: string | null
  action: ActivityAction
  story_id: string | null
  story_title: string | null
  details: Record<string, unknown> | null
  created_at: string
}
```

### Activity Flow
1. User performs action (e.g., publish, pin, delete)
2. Story/team operation succeeds
3. `logActivity()` is called with action details
4. Entry is inserted into `activity_log` table
5. Trainer views in AdminTab (realtime via subscription)

---

## Realtime Subscriptions

### Pattern: Subscribe to Story Changes
```typescript
supabase
  .from('stories')
  .on('*', (payload) => {
    if (payload.new.course_id === courseId &&
        payload.new.publication_name === publicationName) {
      // Update story in local state
    }
  })
  .subscribe()
```

### Pattern: Subscribe to Publication Members
```typescript
supabase
  .from('journalists')
  .on('*', (payload) => {
    if (payload.new.course_id === courseId &&
        payload.new.publication_name === publicationName) {
      // Refresh publication members list
    }
  })
  .subscribe()
```

### Pattern: Subscribe to Activity Log (Trainer Only)
```typescript
supabase
  .from('activity_log')
  .on('INSERT', (payload) => {
    if (payload.new.course_id === courseId) {
      // Add entry to activity log
    }
  })
  .subscribe()
```

### Cleanup
Always unsubscribe on component destroy:
```typescript
onDestroy(() => {
  subscription?.unsubscribe()
})
```

---

## Rich Text Content & Quill Editor

### Overview
Story content supports two formats:
1. **Quill HTML format** (new): Direct HTML output from Quill editor
2. **Legacy block format** (old): Structured JSON blocks for backward compatibility

Content type is detected at render time: `{ html: string }` vs `{ blocks: ContentBlock[] }`

### Quill Editor Implementation
**Location:** `src/components/WriteDrawer.svelte`

```typescript
// Initialize Quill
import Quill from 'quill'
let quillInstance: any = null

async function initQuill() {
  if (!quillContainer) return
  
  quillInstance = new Quill(quillContainer, {
    theme: 'snow',  // Snow theme (toolbar visible)
    modules: {
      toolbar: false  // Custom toolbar below editor
    },
    placeholder: 'Tell your story...'
  })
}

// Get HTML content for saving
const content = quillInstance.root.innerHTML
```

**Toolbar Features (Custom Implementation):**
- Add button (purple, icon-add-fill.svg) with dropdown: Image / Video
- Bold, italic, underline text formatting
- Heading (H2)
- Link insertion
- Separator (horizontal rule)
- Preview & Publish buttons (right side)

**Toolbar Sizing Fix:**
- Icon buttons use fixed `px` sizing (44×44px, 24px icons) via `.toolbar-icon-btn` class
- Prevents DPR/font inheritance scaling issues across iOS/Android devices
- Dropdown menu items properly scoped to avoid squeeze from global button rules

### Content Storage Format (Quill)
```javascript
{
  html: '<p>Paragraph text</p><h2>Heading</h2><p><strong>Bold</strong> text</p><ul><li>List item</li></ul>...'
}
```

### Legacy Block Format (Backward Compatibility)
```javascript
{
  blocks: [
    { type: 'paragraph', text: 'This is a paragraph.' },
    { type: 'heading', text: 'This is an H2 subheading' },
    { type: 'bold', text: 'Bold text portion' },
    { type: 'list', listType: 'ordered' | 'unordered', items: ['First', 'Second', 'Third'] },
    { type: 'separator' },
    { type: 'image', url: 'https://cloudinary.com/image.jpg', caption: 'Image caption', width: 800, height: 450, aspectRatio: '16:9' },
    { type: 'youtube', url: 'https://youtube.com/watch?v=xxx', title: 'Video title' },
    { type: 'video', url: 'https://cloudinary.com/video.mp4', title: 'Cloudinary video' },
    { type: 'link', url: 'https://example.com', text: 'Link text', color: '5422b0' }
  ]
}
```

### Rendering Content
**Location:** `src/lib/content.ts`

**Function:** `renderContent(content, primaryColor): string`
- Auto-detects format (HTML vs blocks)
- Renders Quill HTML directly
- Converts legacy blocks to HTML
- Supports responsive images via Cloudinary optimization

**Function:** `contentToPlainText(content): string`
- Used for text export and previews
- Strips HTML tags from Quill format
- Formats legacy blocks as plain text with markdown hints

### Content Block Types

| Type | Rendering | Storage |
|------|-----------|---------|
| paragraph | `<p>` | text field |
| heading | `<h2>` | text field |
| bold | `<strong>` | text field |
| list | `<ul>` or `<ol>` | items array |
| separator | `<hr>` | none |
| image | `<figure><img />` | url, caption, width, height |
| youtube | `<iframe>` embed | url, title |
| vimeo | `<iframe>` embed | url, title |
| video | `<video>` player | url (Cloudinary), title |
| link | `<a>` with color | url, text, color (publication primary) |

---

## State Management

### Core Stores (`src/lib/stores.ts`)

**Session Store:**
```typescript
export const session = createSessionStore()
// Methods: .set(session), .logout(), .subscribe()
// Auto-persists to localStorage
```

**Derived Stores:**
```typescript
export const isLoggedIn     // boolean
export const isTrainer      // boolean
export const isGuestEditor  // boolean
export const isJournalist   // boolean
```

**Drawer State:**
```typescript
export const writeDrawerOpen        // boolean
export const storyReaderDrawerOpen  // boolean
export const previewDrawerOpen      // boolean
```

**Current Story (Viewing):**
```typescript
export const currentViewingStory
// { id, title, story: Story } | null
```

**Editing Story:**
```typescript
export const editingStory
// Methods: .set(story), .loadStory(partial), .markDirty(), .markSaved(), .reset()
// Tracks: id, title, summary, featuredImageUrl, featuredImageCaption, content, contentHtml, publicationName, status, isDirty, lastSaved
// featured_image_caption stores caption text for the featured image
// contentHtml stores Quill HTML format; content stores legacy blocks format
```

**Publication Colors:**
```typescript
export const teamColors
// { primary: string, secondary: string }
// Updates when user changes publication or publication theme
```

**Notification:**
```typescript
showNotification(type: 'success' | 'error' | 'info', message: string, duration = 2000)
// Auto-hides after duration
```

---

## Component Architecture

### Pages (SvelteKit Routes)
- `src/routes/+page.svelte` — Splash/login
- `src/routes/[courseId]/home/+page.svelte` — Home (drafts/published tabs)
- `src/routes/[courseId]/stream/+page.svelte` — Publication stream
- `src/routes/[courseId]/settings/+page.svelte` — Settings
- `src/routes/share/[publicationName]/+page.svelte` — Public share

### Layout Components
- `FooterNav.svelte` — 4-button footer (home, write, stream, settings)
- `Notification.svelte` — Toast notifications

### Drawers (Full-screen)
- `WriteDrawer.svelte` — Story editor (bottom-up)
- `PreviewDrawer.svelte` — Preview during edit (left-to-right)
- `StoryReaderDrawer.svelte` — Story viewer (bottom-up)

### Forms & Inputs
- `ColorPalette.svelte` — 7-color selector
- `PublicationLogoUpload.svelte` — Logo upload (Cloudinary)
- `ConfirmationToolbar.svelte` — Confirmation actions (save/cancel)
- `LinkModal.svelte` — Link insertion modal
- `YouTubeModal.svelte` — YouTube video insertion modal

### Cards & Lists
- `StoryCard.svelte` — Thumbnail + metadata
- `ThreeDotsMenu.svelte` — Context menu (edit, delete, pin, etc.)
- `TeamMemberItem.svelte` — Member name + remove/promote buttons
- `ActivityLogRow.svelte` — Single activity entry

### Settings Tabs
- `PublicationsTab.svelte` — View all publications (trainer/guest editor only)
- `AdminTab.svelte` — Course controls (trainer only)
- `CombinedAdminTab.svelte` — Combined admin interface

### Publication Management
- `PublicationExpandable.svelte` — Expandable publication card with members
- `PublicationLockToggle.svelte` — Toggle publication settings lock
- `FallbackPublicationLogo.svelte` — Fallback logo display

### Component Communication
- **Props:** Typed data passing
- **Events:** Custom events for actions (edit, delete, pin)
- **Stores:** Shared state (session, notification, editing story)
- **Example:**
  ```javascript
  // StoryCard accepts: story, isEditor, onEdit, onDelete
  // Dispatches: edit, delete events
  // Updates: notification store on action
  ```

---

## Component Dependency Graph

### Store Usage Map

**Session & Auth Stores:**
- `session` (Session | null) — Used by: FooterNav, PreviewDrawer, StoryReaderDrawer, AdminTab, Stream page, Settings page, Layout
- `isLoggedIn` — Used by: Root layout, Course layout
- `isTrainer` — Used by: Settings page
- `isGuestEditor` — Used by: Settings page
- `isJournalist` — Used by: (Derived, rarely directly consumed)

**Drawer State Stores:**
- `writeDrawerOpen` — Used by: FooterNav (toggle), WriteDrawer, Home page
- `storyReaderDrawerOpen` — Used by: StoryReaderDrawer, Stream page, Home page, StoryCard
- `previewDrawerOpen` — Used by: PreviewDrawer, WriteDrawer

**Story & Editing Stores:**
- `currentViewingStory` — Used by: StoryReaderDrawer, PublicationStreamDrawer
- `editingStory` — Used by: WriteDrawer, Home page
- `teamColors` — Used by: Notification, FooterNav, PreviewDrawer, LinkModal, ThreeDotsMenu, StoryCard, (set by Layout on init)

**Notification:**
- `showNotification()` — Called by: PublicationExpandable, ShareToggle, AdminTab, and most story/publication operations

**Colors:**
- `COLOR_PALETTES` — Used by: ColorPalette component

### Component Hierarchy
```
Layout (+layout.svelte)
├── Notification.svelte (subscribes: notification, teamColors)
├── FooterNav.svelte (subscribes: session, writeDrawerOpen, teamColors; dispatches: toggle drawer)
├── Routes:
│   ├── Home (/home/+page.svelte)
│   │   ├── WriteDrawer.svelte (subscribes: editingStory, teamColors, etc.)
│   │   │   ├── PreviewDrawer.svelte (subscribes: previewDrawerOpen, teamColors)
│   │   │   ├── LockWarning.svelte
│   │   │   ├── YouTubeModal.svelte
│   │   │   ├── LinkModal.svelte (subscribes: teamColors)
│   │   │   └── ConfirmationToolbar.svelte
│   │   └── StoryReaderDrawer.svelte
│   │       └── PublicationStreamDrawer.svelte (subscribes: currentViewingStory)
│   │
│   ├── Stream (/stream/+page.svelte)
│   │   ├── StoryCard.svelte (subscribes: teamColors)
│   │   │   └── ThreeDotsMenu.svelte (subscribes: teamColors)
│   │   └── StoryReaderDrawer.svelte
│   │       └── PublicationStreamDrawer.svelte
│   │
│   ├── Settings (/settings/+page.svelte)
│   │   ├── PublicationsTab.svelte
│   │   │   ├── PublicationExpandable.svelte
│   │   │   │   └── TeamMemberItem.svelte
│   │   │   ├── ColorPalette.svelte
│   │   │   ├── PublicationLogoUpload.svelte
│   │   │   └── PublicationLockToggle.svelte
│   │   └── CombinedAdminTab.svelte (subscribes: session)
│   │       ├── ActivityLogRow.svelte
│   │       └── ShareToggle.svelte
│   │
│   └── Public Share (/share/[publicationName]/+page.svelte)
│       └── StoryCard.svelte
│
```

### Critical Store-to-Component Flow
1. **User Login:** Sets `session` → Triggers layout redirect to home
2. **Open WriteDrawer:** `writeDrawerOpen = true` → WriteDrawer mounts → Attempts lock → Shows LockWarning if locked
3. **Save Story:** `editingStory.markSaved()` → WriteDrawer shows success
4. **Publish Story:** `logActivity()` → Admin tab sees new entry (realtime)
5. **Change Publication:** `session.publicationName` updated → `teamColors` updates → UI re-renders with new colors

---

## Error Handling

### Error Types & User Messages
- **Network error:** "Network error. Please check your connection."
- **Validation error:** "Please fill in all required fields."
- **Auth error:** "Your session has expired. Please log in again." + redirect to splash
- **Story locked:** "Story is being edited by [name]" (warning, not error)
- **Upload error:** "Failed to upload image. Please try again."
- **Unique constraint:** "That name is already taken."
- **Foreign key violation:** "Invalid team. Please select a valid team."

### Try-Catch Pattern
```typescript
try {
  const result = await someAsyncOperation()
} catch (error) {
  console.error('Operation failed:', error)
  if (error.message.includes('UNIQUE')) {
    showNotification('error', 'That name is already taken.')
  } else if (error.message.includes('FOREIGN KEY')) {
    showNotification('error', 'Invalid team.')
  } else {
    showNotification('error', 'Something went wrong. Please try again.')
  }
}
```

---

## Export Functionality

### Overview
Stories can be exported to two formats: plain text (.txt) or PDF (.pdf). Both formats include title, author, summary, and all content blocks styled appropriately. Images and videos are referenced as inline text/links.

### Export to Text
```typescript
import { exportToTxt } from '$lib/export'

const story = await getStory(storyId)
exportToTxt(story)
// Downloads: {slugified-title}.txt
```

**Format:**
- Title (bold, 24pt equivalent)
- Author byline (12pt, gray)
- Horizontal separator
- Summary (italic, if present)
- Content blocks converted to plain text
- Lists formatted with bullets or numbers
- Images/videos listed as `[Image: caption]` or `[YouTube: url]`
- Links formatted as `text (url)`

### Export to PDF
```typescript
import { exportToPdf } from '$lib/export'

const story = await getStory(storyId)
await exportToPdf(story)
// Downloads: {slugified-title}.pdf
// Uses jsPDF library (async import to reduce bundle)
```

**Format:**
- Title (bold, 24pt, Helvetica)
- Author byline (12pt, gray)
- Horizontal separator
- Summary (italic, 11pt, if present)
- Content blocks formatted per type:
  - Headings: 14pt bold
  - Bold text: bold Helvetica
  - Paragraphs: 11pt normal
  - Lists: bullets or numbers
  - Separators: centered horizontal line
  - Images: `[Image: caption]` text
  - Videos: `[YouTube: url]` text
  - Links: `text (url)`
- Auto page breaks at y=270mm
- A4 portrait, 20mm margins, 160mm content width

### Helper Functions

**slugify(text): string**
- Converts text to URL-safe filename
- Lowercase, hyphens instead of spaces
- Max 50 characters
- Example: "Breaking News!" → "breaking-news"

**blockToText(block): string**
- Converts any ContentBlock to plain text representation
- Used by both TXT and PDF exports
- Handles all block types including links and videos

**downloadFile(content, filename, mimeType)**
- Creates blob, generates download link
- Triggers browser download
- Cleans up object URLs
- Used internally by both export functions

### When to Add Export Buttons
Export is typically called from:
- Story view/preview screen (download icon)
- Context menus (three-dots menu on published stories)
- Trainer dashboard (bulk export?)

Current implementation: Async import ensures jsPDF is loaded only on-demand, keeping initial bundle size low.

---

## Performance Targets

### Lighthouse (Mobile)
- Score: ≥ 85
- First Contentful Paint: < 2s
- Largest Contentful Paint: < 2.5s
- Interaction to Next Paint: < 200ms
- Cumulative Layout Shift: < 0.1

### Images
- Featured images: Max 800px width, lossy compression (q_auto)
- Publication logos: 1:1 aspect ratio, max 200KB
- Thumbnails: 300px max, lossy compression
- Cloudinary transformations: `w_800,q_auto,f_auto`

### Bundle Size
- Initial bundle: < 200KB gzipped
- Minimal dependencies
- Lazy-load drawers and heavy components

### Database Queries
- Story list pagination: 10 stories per page
- Activity log: 100 entries max per load
- Avoid N+1 queries: Use JOINs and single queries

---

## Cloudinary Integration

### Unsigned Upload
```javascript
// Environment variables
VITE_CLOUDINARY_UPLOAD_PRESET=storyflam_unsigned
VITE_CLOUDINARY_CLOUD_NAME=xxxxx

// Image upload function
async function uploadImage(file) {
  const formData = new FormData()
  formData.append('file', file)
  formData.append('upload_preset', import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET)
  formData.append('folder', 'storyflam/images')
  formData.append('resource_type', 'image')

  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${import.meta.env.VITE_CLOUDINARY_CLOUD_NAME}/image/upload`,
    { method: 'POST', body: formData }
  )

  const data = await response.json()
  return {
    url: data.secure_url,
    width: data.width,
    height: data.height,
    publicId: data.public_id
  }
}

// Video upload function
async function uploadVideo(file) {
  const formData = new FormData()
  formData.append('file', file)
  formData.append('upload_preset', import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET)
  formData.append('folder', 'storyflam/videos')
  formData.append('resource_type', 'video')

  const response = await fetch(
    `https://api.cloudinary.com/v1_1/${import.meta.env.VITE_CLOUDINARY_CLOUD_NAME}/video/upload`,
    { method: 'POST', body: formData }
  )

  const data = await response.json()
  return {
    url: data.secure_url,
    duration: data.duration,
    publicId: data.public_id
  }
}
```

### Image & Video Optimization Functions
```typescript
// Get optimized image URL with transformations
getOptimizedUrl(url: string, width: number = 800): string
// Adds Cloudinary transformation: w_800,q_auto,f_auto (width, quality, format)

// Get thumbnail (square crop for story cards)
getThumbnailUrl(url: string, size: number = 300): string
// Adds Cloudinary transformation: w_300,h_300,c_fill,q_auto,f_auto
// Returns 300x300px square, auto quality and format
```

### Video Rendering in Editor & Published View
**WriteDrawer.svelte:** Displays video upload progress and preview  
**Content Rendering:** `renderContent()` in `src/lib/content.ts` converts video blocks to `<video>` tags with Cloudinary URLs  
**Published View:** Videos render as full-width responsive `<video>` elements with `controls` and `playsinline` attributes  
**Player Library:** Plyr 3.8.4 can be used for enhanced video controls (currently uses native HTML5 video)

---

## Known Limitations & Technical Debt

### Security
- **No server-side authorization:** Permission checks are client-side only. All story/team operations are validated in browser. A malicious user could craft API calls to bypass client checks. **Mitigation:** Use Supabase RLS (Row-Level Security) policies to enforce server-side permissions.
- **Session tokens not validated server-side:** Session contains a UUID token that's stored in localStorage but never validated against a backend. **Mitigation:** Implement session validation endpoint or use Supabase Auth for better session management.
- **Trainer/Guest Editor IDs are plaintext:** Trainer and guest editor passwords stored unencrypted in `newslabs` table. **Mitigation:** Consider API keys or passwordless auth (magic links, OAuth).

### Data Integrity
- **No atomic transactions:** Publishing a story and logging activity are two separate database calls. If the second fails, the log is missing. **Mitigation:** Use Supabase transaction functions or move activity logging to a database trigger.
- **Lock timeout is client-side:** Locks depend on client checking `locked_at` timestamp. A client could hold a lock indefinitely if it crashes before releasing. **Mitigation:** Implement server-side lock cleanup job (e.g., clear locks older than 10 minutes every 5 minutes).
- **Publication deletion logic incomplete:** No database cascade for publication deletion; stories orphaned when publication deleted. **Mitigation:** Use database triggers or enforce cascade on delete at the application level.

### Performance & Scalability
- **No pagination:** `getPublicationStream()` fetches all published stories at once. Large publications (1000+ stories) will cause performance issues. **Mitigation:** Implement cursor-based pagination (fetch 10-20 stories per page).
- **Realtime subscriptions always-on:** Subscriptions are created but rarely cleaned up. Long-lived pages (e.g., stream) accumulate multiple subscriptions. **Mitigation:** Explicit unsubscribe on component destroy; consider debouncing subscription updates.
- **No caching:** Every page load refetches all data from Supabase. No local caching layer. **Mitigation:** Implement SvelteKit data loading (`+page.server.ts`) or client-side cache store.

### Features Not Yet Implemented
- **Bulk export:** Admin tab could allow exporting all stories in a course as ZIP or CSV. Currently only individual story export available.
- **Search:** No full-text search across stories. Users must scroll through entire stream.
- **Comments/Feedback:** No commenting system on published stories; no way for readers to provide feedback to authors.
- **Draft auto-save:** No auto-save interval; users must manually click save. **Mitigation:** Implement auto-save every 30 seconds during editing.
- **Story versions/history:** No revision tracking

### Code Quality
- **Large components:** `WriteDrawer.svelte` is 1269 lines; difficult to maintain and test. **Mitigation:** Break into smaller sub-components (Editor, ToolBar, Modal, etc.).
- **No unit tests:** No test suite for Svelte components or utility functions. **Mitigation:** Set up Vitest + Svelte Testing Library.
- **Minimal TypeScript strict mode:** Types are defined but not rigorously enforced. **Mitigation:** Enable `strict: true` in `tsconfig.json`; fix type errors.
- **Error handling inconsistent:** Some functions use `try-catch`, others use Supabase error objects. **Mitigation:** Create standardized error handling utility.

### Known Bugs & Issues
- **Lock timeout edge case:** If user's clock is ahead of server, `isLockExpired()` may incorrectly report lock as expired. **Impact:** Low; unlikely in practice.
- **Team colors not synced:** If team colors change while user is viewing stream, colors don't update without page refresh. **Impact:** Minor; colors persist for session.
- **Image upload size limit:** No client-side validation of file size before upload. Large files will fail silently. **Impact:** Poor UX; should show error message.

### Browser & Device Support
- **Mobile viewport:** Designed for mobile, but not tested on older devices (iOS < 13, Android < 8). **Mitigation:** Test on BrowserStack or similar.
- **Offline support:** No service worker or offline mode. Page fully broken if offline. **Mitigation:** Implement PWA with offline cache.

### Deployment & DevOps
- **No environment management:** `.env.example` not checked in; setup instructions unclear. **Mitigation:** Add setup docs to README.
- **No monitoring/logging:** No error tracking (Sentry) or analytics. **Mitigation:** Integrate error tracking early.
- **No CI/CD pipeline:** Builds & deploys manual via CloudFlare Pages. **Mitigation:** Set up GitHub Actions for automated tests & deploy.

### Dependencies
- **Supabase version:** Built on `@supabase/supabase-js ^2.38.4`; may need updates for security fixes. **Mitigation:** Regular dependency audits.
- **jsPDF limitations:** PDF export doesn't support images embedded directly (only referenced as text). **Mitigation:** Consider alternative PDF library (pdfkit, html2pdf) if image embedding needed.

### Documentation Gaps
- **No inline comments:** Code lacks JSDoc comments explaining complex logic. **Mitigation:** Add comments to business-critical functions (lock logic, publish flow).
- **Setup instructions missing:** No `.env.setup` or deployment guide. **Mitigation:** Add SETUP.md with Supabase setup, environment variables, and local dev instructions.
- **Component API documentation:** Props and events not documented for reusable components. **Mitigation:** Add prop/event documentation as JSDoc blocks.

---

**End of Technical Specification.**
