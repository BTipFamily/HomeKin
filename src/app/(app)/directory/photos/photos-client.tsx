'use client'

import { useEffect, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { saveProfilePhotos } from '@/lib/actions/profile-photos'
import { MAX_BULK_PHOTOS, matchPhotos } from '@/lib/photo-matching'
import { preparePhoto } from '@/lib/photo-prepare'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { AlertCircle, CheckCircle2, ImagePlus, Loader2, X } from 'lucide-react'

type Person = { id: string; name: string; branch: string | null; hasPhoto: boolean }

type Item = {
  key: string
  fileName: string
  /** Null until the browser has read and shrunk the file. */
  photo: { blob: Blob; url: string } | null
  memberId: string
  /** Matched on less than a full name, and nobody has confirmed it since. */
  isGuess: boolean
  problem: string | null
}

const UPLOADS_AT_ONCE = 3
const UNREADABLE =
  'This browser cannot open this photo. iPhone HEIC photos open in Safari, or save it as a JPG first.'
const NOT_SAVED = 'This one was not saved. Someone may have just added a photo for them.'

const plural = (n: number) => `${n} photo${n === 1 ? '' : 's'}`

/** Some browsers give an iPhone's HEIC file no type at all, so its name counts too. */
const isPhoto = (file: File) => file.type.startsWith('image/') || /\.hei[cf]$/i.test(file.name)

export default function PhotosClient({ people }: { people: Person[] }) {
  const [items, setItems] = useState<Item[]>([])
  const [saving, setSaving] = useState(false)
  const [savedCount, setSavedCount] = useState(0)
  const [error, setError] = useState('')
  const [isDragging, setIsDragging] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const byId = new Map(people.map((p) => [p.id, p]))
  const chosen = new Set(items.map((i) => i.memberId).filter(Boolean))
  const ready = items.filter((i) => i.photo && i.memberId)
  const reading = items.some((i) => !i.photo && !i.problem)
  const missing = people.filter((p) => !p.hasPhoto)
  const withPhoto = people.filter((p) => p.hasPhoto)

  // Matching forty photos is real work; do not lose it to a reload or a closed tab.
  const hasUnsaved = items.length > 0
  useEffect(() => {
    if (!hasUnsaved) return
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [hasUnsaved])

  function patch(key: string, change: Partial<Item>) {
    setItems((now) => now.map((i) => (i.key === key ? { ...i, ...change } : i)))
  }

  async function addFiles(list: FileList | null) {
    const picked = Array.from(list ?? [])
    if (inputRef.current) inputRef.current.value = ''
    if (picked.length === 0) return

    const photos = picked.filter(isPhoto)
    const files = photos.slice(0, MAX_BULK_PHOTOS - items.length)
    const notes = []
    if (photos.length < picked.length) {
      notes.push(`${picked.length - photos.length} skipped: not a photo.`)
    }
    if (files.length < photos.length) {
      notes.push(`Only ${MAX_BULK_PHOTOS} photos at a time. Save these, then add the rest.`)
    }
    setError(notes.join(' '))
    setSavedCount(0)

    const matches = matchPhotos(
      files.map((f) => f.name),
      people.filter((p) => !chosen.has(p.id))
    )
    const added = files.map((file, i) => ({
      file,
      item: {
        key: crypto.randomUUID(),
        fileName: file.name,
        photo: null,
        memberId: matches[i]?.memberId ?? '',
        isGuess: matches[i]?.sure === false,
        problem: null,
      } satisfies Item,
    }))
    setItems((now) => [...now, ...added.map((a) => a.item)])

    // One at a time: forty full-size phone photos open together can run a
    // phone out of memory.
    for (const { file, item } of added) {
      const blob = await preparePhoto(file)
      patch(
        item.key,
        blob
          ? { photo: { blob, url: URL.createObjectURL(blob) } }
          : { problem: UNREADABLE, memberId: '', isGuess: false }
      )
    }
  }

  function remove(item: Item) {
    if (item.photo) URL.revokeObjectURL(item.photo.url)
    setItems((now) => now.filter((i) => i.key !== item.key))
  }

  async function save() {
    setSaving(true)
    setError('')
    const bucket = createClient().storage.from('profile-photos')
    const queue = [...ready]
    const uploaded: { memberId: string; path: string; replace: boolean }[] = []

    async function uploadNext(): Promise<void> {
      const item = queue.shift()
      if (!item?.photo) return
      const { memberId } = item
      const path = `${memberId}/${Date.now()}.jpg`
      // An ArrayBuffer, not the Blob: see the Safari note in photo-upload.tsx.
      const { error: uploadError } = await bucket.upload(path, await item.photo.blob.arrayBuffer(), {
        contentType: 'image/jpeg',
      })
      if (uploadError) patch(item.key, { problem: `Could not upload: ${uploadError.message}` })
      else uploaded.push({ memberId, path, replace: byId.get(memberId)?.hasPhoto ?? false })
      return uploadNext()
    }

    try {
      await Promise.all(Array.from({ length: UPLOADS_AT_ONCE }, uploadNext))
      if (uploaded.length === 0) return

      const result = await saveProfilePhotos(uploaded)
      const saved = new Set(result.savedIds)
      const unused = uploaded.filter((u) => !saved.has(u.memberId))
      if (unused.length > 0) await bucket.remove(unused.map((u) => u.path))

      const refused = new Set(unused.map((u) => u.memberId))
      for (const i of ready) if (i.photo && saved.has(i.memberId)) URL.revokeObjectURL(i.photo.url)
      setItems((now) =>
        now
          .filter((i) => !saved.has(i.memberId))
          .map((i) => (refused.has(i.memberId) ? { ...i, problem: result.error ?? NOT_SAVED } : i))
      )
      setSavedCount(saved.size)
    } catch {
      // Uploaded files are left where they are: the save may have gone through
      // before the connection dropped, and deleting them would break it.
      setError('The connection dropped while saving. Reload the page to see which photos were saved.')
    } finally {
      setSaving(false)
    }
  }

  const option = (p: Person, current: string) => (
    <option key={p.id} value={p.id} disabled={p.id !== current && chosen.has(p.id)}>
      {p.branch ? `${p.name} (${p.branch})` : p.name}
    </option>
  )

  return (
    <div className="space-y-6">
      <div
        onDragOver={(e) => {
          e.preventDefault()
          setIsDragging(true)
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault()
          setIsDragging(false)
          if (!saving) addFiles(e.dataTransfer.files)
        }}
        className={`flex flex-col items-center gap-3 rounded-2xl border border-dashed p-8 text-center transition-colors ${
          isDragging ? 'border-primary bg-primary/5' : 'bg-card'
        }`}
      >
        <ImagePlus className="h-8 w-8 text-muted-foreground" aria-hidden />
        <Button
          type="button"
          variant={items.length > 0 ? 'outline' : 'default'}
          onClick={() => inputRef.current?.click()}
          disabled={saving}
        >
          {items.length > 0 ? 'Add More Photos' : 'Choose Photos'}
        </Button>
        <p className="max-w-md text-sm text-muted-foreground">
          Or drag them here. If a file is named after the person, like{' '}
          <strong>Linda Carter.jpg</strong>, we&apos;ll fill in the name for you.
        </p>
        <p className="text-sm text-muted-foreground">
          {missing.length === 0
            ? 'Everyone has a photo.'
            : `${missing.length} of ${people.length} people still need a photo.`}
        </p>
        <input
          ref={inputRef}
          type="file"
          accept="image/*,.heic,.heif"
          multiple
          className="sr-only"
          aria-label="Choose photos"
          onChange={(e) => addFiles(e.target.files)}
          disabled={saving}
        />
      </div>

      <div aria-live="polite" className="space-y-2 empty:hidden">
        {savedCount > 0 && (
          <p className="flex items-center gap-2 rounded-xl border border-success-border bg-success-surface p-3 text-sm text-success-foreground">
            <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
            {plural(savedCount)} saved.
          </p>
        )}
        {error && (
          <p className="flex items-start gap-2 text-sm text-destructive">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            {error}
          </p>
        )}
      </div>

      {items.length > 0 && (
        <>
          <ul className="space-y-3">
            {items.map((item) => (
              <li key={item.key}>
                <Card>
                  <CardContent className="flex items-center gap-4 p-4">
                    <div className="flex h-20 w-20 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted">
                      {item.photo ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={item.photo.url} alt="" className="h-full w-full object-cover" />
                      ) : item.problem ? (
                        <AlertCircle className="h-5 w-5 text-destructive" aria-hidden />
                      ) : (
                        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden />
                      )}
                    </div>

                    <div className="min-w-0 flex-1 space-y-1.5">
                      <p className="truncate text-xs text-muted-foreground">{item.fileName}</p>
                      {(item.photo || !item.problem) && (
                        <select
                          aria-label={`Who is in ${item.fileName}?`}
                          value={item.memberId}
                          disabled={saving}
                          onChange={(e) =>
                            patch(item.key, { memberId: e.target.value, isGuess: false, problem: null })
                          }
                          className="h-10 w-full max-w-sm rounded-xl border border-input bg-card px-3 text-sm focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                        >
                          <option value="">Who is this?</option>
                          {missing.length > 0 && (
                            <optgroup label="Needs a photo">
                              {missing.map((p) => option(p, item.memberId))}
                            </optgroup>
                          )}
                          {withPhoto.length > 0 && (
                            <optgroup label="Already has a photo">
                              {withPhoto.map((p) => option(p, item.memberId))}
                            </optgroup>
                          )}
                        </select>
                      )}
                      {item.isGuess && (
                        <p className="text-xs font-medium text-warning-foreground">
                          Best guess from the file name. Please check it.
                        </p>
                      )}
                      {byId.get(item.memberId)?.hasPhoto && (
                        <p className="text-xs font-medium text-warning-foreground">
                          Replaces the photo they have now.
                        </p>
                      )}
                      {item.problem && <p className="text-xs text-destructive">{item.problem}</p>}
                    </div>

                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() => remove(item)}
                      disabled={saving}
                      aria-label={`Remove ${item.fileName}`}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>

          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={save} disabled={saving || reading || ready.length === 0}>
              {(saving || reading) && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />}
              {saving ? 'Saving...' : reading ? 'Reading photos...' : `Save ${plural(ready.length)}`}
            </Button>
            {!reading && ready.length < items.length && (
              <p className="text-sm text-muted-foreground">
                {`${plural(items.length - ready.length)} won’t be saved yet.`}
              </p>
            )}
          </div>
        </>
      )}
    </div>
  )
}
