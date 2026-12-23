// Working out whose face is in "Linda Carter.jpg".
//
// Only ever a suggestion: the committee sees every photo beside the name it was
// matched to before anything is saved. So a file that fits two people equally
// well gets nobody, because an empty box is noticed and a wrong name may not be.

export type PhotoPerson = { id: string; name: string }

/** `sure` is false when the match is worth a second look. */
export type PhotoMatch = { memberId: string; sure: boolean }

/** How many photos can be lined up at once. */
export const MAX_BULK_PHOTOS = 100

const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv'])

function words(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/[\p{M}'’]/gu, '')
    .toLowerCase()
    .split(/[^\p{L}]+/u)
    .filter(Boolean)
}

function matchOne(fileName: string, people: PhotoPerson[]): PhotoMatch | null {
  const inFile = new Set(words(fileName.replace(/\.[^.]+$/, '')))

  const fullNames: { id: string; score: number; hasFirst: boolean }[] = []
  const firstNames: string[] = []

  for (const person of people) {
    const all = words(person.name)
    const main = all.filter((w) => !SUFFIXES.has(w))
    if (main.length === 0) continue
    const first = main[0]
    const last = main[main.length - 1]

    if (main.length > 1) {
      // "LindaCarter.jpg" arrives as one word.
      const joined = inFile.has(first + last) || inFile.has(main.join(''))
      const others = main.slice(0, -1).filter((w) => w.length > 1 && inFile.has(w))
      if (joined || (inFile.has(last) && others.length > 0)) {
        const found = joined ? all.length : all.filter((w) => inFile.has(w)).length
        // Someone whose whole name is there beats someone with a word missing,
        // which is what separates a father from a son with "Jr." after his name.
        const score = found === all.length ? 1000 + found : found
        fullNames.push({ id: person.id, score, hasFirst: joined || inFile.has(first) })
        continue
      }
    }
    if (first.length > 2 && inFile.has(first)) firstNames.push(person.id)
  }

  if (fullNames.length > 0) {
    fullNames.sort((a, b) => b.score - a.score)
    const [best, next] = fullNames
    if (next && next.score === best.score) return null
    return { memberId: best.id, sure: best.hasFirst && !next }
  }

  return firstNames.length === 1 ? { memberId: firstNames[0], sure: false } : null
}

/**
 * One suggestion per file, in order, and never the same person twice: with two
 * photos of Linda the first full-name match keeps her and the other is left for
 * the committee to decide.
 */
export function matchPhotos(fileNames: string[], people: PhotoPerson[]): (PhotoMatch | null)[] {
  const matches = fileNames.map((name) => matchOne(name, people))
  const taken = new Set<string>()
  const claim = (sure: boolean) =>
    matches.forEach((match, i) => {
      if (!match || match.sure !== sure) return
      if (taken.has(match.memberId)) matches[i] = null
      else taken.add(match.memberId)
    })
  claim(true)
  claim(false)
  return matches
}

/**
 * Whether a storage path is one the uploader could have made for this person.
 * The path arrives from the browser and becomes their public photo link, so it
 * has to sit directly in their own folder.
 */
export function isProfilePhotoPath(memberId: string, path: string): boolean {
  const [folder, file, ...rest] = path.split('/')
  return folder === memberId && rest.length === 0 && /^[\w-]+\.jpg$/.test(file ?? '')
}
