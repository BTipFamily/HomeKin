import { describe, expect, it } from 'vitest'
import { isProfilePhotoPath, matchPhotos } from '@/lib/photo-matching'

const people = [
  { id: 'linda', name: 'Linda Marie Carter' },
  { id: 'thomas', name: 'Thomas Carter' },
  { id: 'jose', name: 'José Álvarez' },
  { id: 'mary1', name: 'Mary Carter' },
  { id: 'mary2', name: 'Mary Jones' },
  { id: 'senior', name: 'James Reed' },
  { id: 'junior', name: 'James Reed Jr.' },
  { id: 'obrien', name: "Pat O'Brien" },
  { id: 'bob', name: 'Robert "Bob" Hill' },
]
const match = (file: string) => matchPhotos([file], people)[0]

describe('matchPhotos', () => {
  it.each([
    ['Linda Carter.jpg', 'linda'],
    ['linda_marie-carter (2).JPG', 'linda'],
    ['Carter, Thomas 2019.png', 'thomas'],
    ['ThomasCarter.jpeg', 'thomas'],
    ['jose alvarez.jpg', 'jose'],
    ["pat o'brien.jpg", 'obrien'],
    ['PatOBrien.jpg', 'obrien'],
  ])('is sure about %s', (file, id) => {
    expect(match(file)).toEqual({ memberId: id, sure: true })
  })

  it('asks for a second look at a first name or a nickname', () => {
    expect(match('thomas.jpg')).toEqual({ memberId: 'thomas', sure: false })
    expect(match('Bob Hill.jpg')).toEqual({ memberId: 'bob', sure: false })
  })

  it('tells a father from a son, and flags both', () => {
    expect(match('James Reed.jpg')).toEqual({ memberId: 'senior', sure: false })
    expect(match('James Reed Jr.jpg')).toEqual({ memberId: 'junior', sure: false })
  })

  it('picks nobody when it could be two people, or says nothing about anyone', () => {
    expect(match('mary.jpg')).toBeNull()
    expect(match('Carter.jpg')).toBeNull()
    expect(match('IMG_4821.HEIC')).toBeNull()
    expect(
      matchPhotos(['Ann Lee.jpg'], [
        { id: 'a', name: 'Ann Lee' },
        { id: 'b', name: 'Ann Lee' },
      ])
    ).toEqual([null])
  })

  it('gives each person one photo, and a full name wins over a first name', () => {
    expect(matchPhotos(['thomas.jpg', 'Thomas Carter.jpg', 'Thomas Carter 2.jpg'], people)).toEqual([
      null,
      { memberId: 'thomas', sure: true },
      null,
    ])
  })
})

describe('isProfilePhotoPath', () => {
  it('accepts only a file directly in that person’s folder', () => {
    expect(isProfilePhotoPath('m1', 'm1/1766400000000.jpg')).toBe(true)
    expect(isProfilePhotoPath('m1', 'm2/1766400000000.jpg')).toBe(false)
    expect(isProfilePhotoPath('m1', 'm1/../m2/1.jpg')).toBe(false)
    expect(isProfilePhotoPath('m1', 'm1/..')).toBe(false)
    expect(isProfilePhotoPath('m1', 'm1/a.svg')).toBe(false)
    expect(isProfilePhotoPath('m1', 'm1')).toBe(false)
  })
})
