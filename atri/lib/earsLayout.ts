// @ts-nocheck -- Atri visualiser code, type-checked in its own project (strict: false)
/**
 * THE EARS' OUTPUT LAYOUT (ears.ts writes it in the worklet; the drive, the Theater and the harnesses read it).
 * Its own module with no imports, so a reader (the sphere's drive on the public site) does not pull the analyser.
 */
/** packed output, monotonic counters (diff them; never threshold) and values */
export const EAR_LEN = 60
export const EA = {
  kickN: 0, snareN: 1, hatN: 2, crashN: 3,
  kickS: 4, snareS: 5, hatS: 6, crashS: 7,        // strength sums (monotonic): diff, divide by the count diff
  time: 8,                                        // seconds of audio heard
  kickLast: 9, snareLast: 10, hatLast: 11,        // strength of the newest hit of each, latched
  low: 12, body: 13, noise: 14, air: 15,          // band levels relative to their own recent peak, [0,1]
  // THE CLOCK (BeatClock below): fired ON the predicted beat, not after it
  beatN: 16, downN: 17,                           // counters: beats, downbeats
  phase: 18,                                      // [0,1) position inside the current beat
  bpm: 19, conf: 20,                              // tempo (0 = none), confidence [0,1]
  barPos: 21,                                     // 0..3: which beat of the bar the last beat was (0 = downbeat)
  phrasePos: 22,                                  // 0..7: which bar of an 8-bar phrase
  untilBeat: 23,                                  // seconds until the next predicted beat (for the screen's own lead)
  beatAt: 24,                                     // audio time of the last beat (seconds, same clock as `time`)
  // THE SHAPE OF THE SONG (Structure below)
  build: 25,                                      // [0,1] tension rising: roll speeding up, filter/noise rising, bass gone
  breath: 26,                                     // [0,1] the floor fell out (the breath before a drop)
  dropN: 27, dropS: 28, dropAt: 29,               // the drop: counter, strength sum, audio time of the newest
  sectionN: 30,                                   // the arrangement changed (counter)
  energy: 31,                                     // [0,1] how full this moment is against the song's own full
  // WHAT IS SUNG AND PLAYED (Tonal below, from the long window)
  voice: 32,                                      // [0,1] a voice (or a voice-like lead) is singing/speaking now
  voicePitch: 33,                                 // its pitch, Hz (0 when none)
  sylN: 34,                                       // syllables (counter): onsets inside the voice
  noteN: 35, noteS: 36,                           // tonal onsets (piano, plucks, guitar, leads): counter, strength sum
  bassNote: 37,                                   // the bass note, MIDI number (0 when none)
  bassN: 38,                                      // bass note changes (counter)
  glide: 39,                                      // the bass sliding, semitones per second (signed)
  chordN: 40,                                     // the harmony moved (counter)
  chroma0: 41,                                    // ...12 pitch classes, unit sum: chroma0 .. chroma0 + 11
  mode: 53,                                       // [-1,1] minor .. major (of the last ~10 s)
  key: 54,                                        // 0..11 tonic pitch class of the best-fitting key
  tonal: 55,                                      // [0,1] how much of the sound is pitched
  beatS: 56,                                      // beat strength sum (monotonic): the one strongest, scaled by how full
  pulse: 57,                                      // [0,1] how much the sound marks its beats now (0 in silence, low in a pad)
  melody: 58,                                     // the tune's place in its contour [0,1] (0.5 = the middle of the last few s)
  melodyK: 59,                                    // [0,1] how clearly a tune is there (any instrument or a voice; 0 = none)
} as const
