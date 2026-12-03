/**
 * RC4-04 S3 / area #7 — offline corpus measurement for the SHIPPED
 * grammar engine (Harper, via getGrammarLinter — the exact linter
 * the product constructs). No engine was added, swapped or removed;
 * this file only measures the shipped one.
 *
 * Corpus provenance: authored for this test (Dec 2026), extending
 * the two error patterns exercised end-to-end in RC3-17 (a "Teh"
 * typo and a "the the" repetition). 140 labeled error sentences —
 * 20 each across 7 error types — plus 30 clean controls.
 * Detection criterion: Harper returns at least one lint of ANY kind
 * for the sentence. This test asserts only structural facts (corpus
 * size, every type present, results recorded per type); it does NOT
 * assert a quality threshold. The measured rates are printed in the
 * test output and reported verbatim by the slice.
 */
import { describe, expect, it } from 'vitest'

import { getGrammarLinter, GRAMMAR_ENGINE_LIMITS } from '../../src/modules/editorial/grammar'

export const GRAMMAR_CORPUS: Record<string, string[]> = {
  spelling: [
    'Teh editor reviewed the draft carefully.',
    'Please recieve the package at the front desk.',
    'The adress on the envelope was wrong.',
    'We keep the two lists seperate for clarity.',
    'The error occured twice during the test.',
    'She will definately attend the meeting.',
    'The goverment announced a new policy today.',
    'He is writting a letter to the council.',
    'The enviroment needs stronger protection laws.',
    'The hotel can accomodate fifty guests easily.',
    'Bring only the neccessary documents with you.',
    'An independant review confirmed the results.',
    'The existance of the file was disputed.',
    'Their arguement convinced nobody in the room.',
    'Mark the calender for next friday morning.',
    'The train is comming into the station now.',
    'We finaly finished the long report last night.',
    'That was a realy difficult exam for everyone.',
    'The cat hid beneth the wooden porch steps.',
    'She gave a brillant speech at the ceremony.',
  ],
  agreement: [
    'The editor review the drafts every morning.',
    'The dogs barks at every passing car.',
    'She go to the office by bus daily.',
    'The team are winning the game tonight.',
    'Each of the students have a locker.',
    'The list of items are on the desk.',
    'He don\u2019t know the answer to that.',
    'The committee meet every thursday afternoon.',
    'My brother live in a small town nearby.',
    'The children plays outside after lunch.',
    'Neither of the answers are correct today.',
    'The box of chocolates were empty by noon.',
    'It don\u2019t matter what they say now.',
    'The manager approve all requests on fridays.',
    'One of the windows were left open overnight.',
    'The birds sings at dawn every spring.',
    'His advice were useful during the crisis.',
    'The data shows a clear trend this year.',
    'Everybody know the rules of the game.',
    'The scissors is on the kitchen counter.',
  ],
  article: [
    'She adopted a cat from an shelter downtown.',
    'He is a honest man in every dealing.',
    'I need an advice about my coursework.',
    'We saw a eagle circling above the valley.',
    'She gave me a useful informations yesterday.',
    'He waited a hour for the delayed train.',
    'This is an university with a fine library.',
    'She ate a apple for lunch this afternoon.',
    'He is an european tourist visiting texas.',
    'I heard a owl hooting behind the barn.',
    'She wants to become a engineer someday.',
    'The recipe calls for an cup of flour.',
    'He drew a arrow on the whiteboard.',
    'We stayed at a hotel near an beach resort.',
    'She read a interesting book last weekend.',
    'He bought an house beside the river.',
    'It was a honor to meet the mayor.',
    'She carried a umbrella in the rain.',
    'He works as a electrician in the city.',
    'The museum is an historic landmark downtown.',
  ],
  splice: [
    'The rain stopped, we went outside to play.',
    'She finished her homework, she went to bed.',
    'The dog barked loudly, the neighbors complained bitterly.',
    'It was getting late, we decided to head home.',
    'He loves pizza, he eats it every friday.',
    'The movie was long, I fell asleep halfway.',
    'We ran to the station, the train had already left.',
    'The cake looked delicious, everyone wanted a slice.',
    'She studied hard, she passed the final exam.',
    'The road was icy, driving was dangerous that night.',
    'He opened the window, fresh air filled the room.',
    'The meeting ended early, we grabbed coffee together.',
    'My phone died, I could not call for help.',
    'The garden bloomed early, the bees returned quickly.',
    'She smiled warmly, the child calmed down at once.',
    'The store closed early, we missed the big sale.',
    'It snowed all night, school was canceled by morning.',
    'The band played loudly, the crowd danced for hours.',
    'He forgot his keys, he waited outside in the cold.',
    'The soup simmered slowly, dinner would be ready soon.',
  ],
  homophone: [
    'Their going to the park after lunch today.',
    'Your welcome to join us for dinner tonight.',
    'Its raining heavily outside the office window.',
    'The book you want is over they\u2019re on the shelf.',
    'I can hear the their voices through the wall.',
    'She wore a pear of shoes to the dance.',
    'The knight rode through the dark knight alone.',
    'We need to buy more flower for the baking class.',
    'His waist was entirely due to careless planning.',
    'The bare necessities include food and water daily.',
    'They past the old church on their walk home.',
    'The principal principle guided every school decision carefully.',
    'Hear is the report you asked for yesterday.',
    'The team celebrated there victory after the game.',
    'She tied the not carefully before the climb.',
    'The whether forecast predicts rain all weekend long.',
    'He road his bicycle down the quiet street.',
    'The peace treaty ended years of constant war.',
    'Our team will loose the game without practice.',
    'The sail begins at noon on the harbor dock.',
  ],
  capitalization: [
    'the editor lives in texas with her family.',
    'on monday we met john at the station.',
    'she traveled to paris for the conference.',
    'the mississippi river floods in the spring.',
    'i finished reading the report this morning.',
    'mr. carter teaches history at the high school.',
    'we celebrate christmas with the whole family.',
    'the amazon rainforest is home to many species.',
    'he speaks english and spanish fluently at work.',
    'the statue of liberty stands in new york harbor.',
    'my uncle lives in chicago near lake michigan.',
    'the committee meets every january to plan ahead.',
    'she works for microsoft as a product manager.',
    'the pacific ocean borders california to the west.',
    'we visited the grand canyon last summer together.',
    'dr. reed will see you now in room four.',
    'the french revolution began in the eighteenth century.',
    'he graduated from harvard university last spring semester.',
    'the book was written by charles dickens himself.',
    'thanksgiving falls on a thursday in november yearly.',
  ],
  punctuation: [
    'The editors desk is covered with papers today.',
    'Wait, the train leaves at noon doesn\u2019t it.',
    'She said "the meeting is canceled" and left.',
    'The childrens toys were scattered across the floor.',
    'Lets eat grandma before the movie starts tonight.',
    'The report is due on friday, however we need more time.',
    'My sisters car broke down on the highway.',
    'He asked if I was coming to the party?',
    'The dogs tail wagged when its owner returned.',
    'We bought apples oranges and bread at the market.',
    'The teachers lounge is on the second floor.',
    'Its a beautiful day for a long walk outside.',
    'The companys profits rose sharply this quarter alone.',
    'Don\u2019t forget to lock the door, when you leave.',
    'The students books were left in the classroom.',
    'She whispered "hurry up" and pointed at the clock.',
    'The farmers market opens at dawn on saturdays.',
    'He cant swim across the river safely today.',
    'The womens restroom is down the long hall.',
    'Their coming over later, for dinner at seven.',
  ],
  clean: [
    'The editor reviewed the draft carefully before the meeting.',
    'She adopted a cat from the shelter downtown last week.',
    'The team is winning the game by two points tonight.',
    'Please receive the package at the front desk tomorrow.',
    'He is an honest man in every dealing with clients.',
    'The rain stopped, and we went outside to play soccer.',
    'They are going to the park after lunch today.',
    'It is raining heavily outside the office window now.',
    'The committee meets every Thursday afternoon at three.',
    'My brother lives in a small town nearby with his family.',
    'The editor\u2019s desk is covered with papers and books today.',
    'We bought apples, oranges, and bread at the market.',
    'She traveled to Paris for the conference last spring.',
    'The Mississippi River floods during the spring rains.',
    'I finished reading the report early this morning.',
    'The hotel can accommodate fifty guests quite easily.',
    'Bring only the necessary documents with you tomorrow.',
    'The children play outside after lunch every day.',
    'Each of the students has a locker in the hallway.',
    'The list of items is on the desk near the door.',
    'She gave a brilliant speech at the graduation ceremony.',
    'The garden bloomed early, and the bees returned quickly.',
    'He rode his bicycle down the quiet street at dawn.',
    'The peace treaty ended years of constant war abroad.',
    'Your welcome mat sits outside the front door today.',
    'The data show a clear trend in this year\u2019s survey.',
    'Everybody knows the rules of the game by heart.',
    'The box of chocolates was empty by noon today.',
    'We celebrate Christmas with the whole extended family.',
    'Dr. Reed will see you now in room four downstairs.',
  ],
}
export const CLEAN_CONTROLS: string[] = GRAMMAR_CORPUS.clean

describe('RC4-04 #7 — Harper corpus measurement (offline, shipped engine)', () => {
  it('measures detection per error type and false positives on clean text', async () => {
    const errorTypes = Object.keys(GRAMMAR_CORPUS).filter((key) => key !== 'clean')
    expect(errorTypes.length).toBeGreaterThanOrEqual(6)
    const errorTotal = errorTypes.reduce((sum, key) => sum + GRAMMAR_CORPUS[key].length, 0)
    expect(errorTotal).toBeGreaterThanOrEqual(120)
    for (const key of errorTypes) expect(GRAMMAR_CORPUS[key].length).toBeGreaterThanOrEqual(15)
    expect(CLEAN_CONTROLS.length).toBeGreaterThanOrEqual(20)

    const linter = await getGrammarLinter()
    const results: Record<string, { total: number; detected: number; rate: number }> = {}
    let detectedTotal = 0
    for (const key of errorTypes) {
      let detected = 0
      for (const sentence of GRAMMAR_CORPUS[key]) {
        if ((await linter.lint(sentence)).length > 0) detected += 1
      }
      results[key] = {
        total: GRAMMAR_CORPUS[key].length,
        detected,
        rate: detected / GRAMMAR_CORPUS[key].length,
      }
      detectedTotal += detected
    }
    let falsePositives = 0
    for (const sentence of CLEAN_CONTROLS) {
      if ((await linter.lint(sentence)).length > 0) falsePositives += 1
    }
    const summary = {
      engine: 'harper (shipped, local)',
      corpusSize: errorTotal + CLEAN_CONTROLS.length,
      errorSentences: errorTotal,
      cleanControls: CLEAN_CONTROLS.length,
      perType: results,
      overallDetection: {
        detected: detectedTotal,
        total: errorTotal,
        rate: detectedTotal / errorTotal,
      },
      cleanFalsePositives: {
        flagged: falsePositives,
        total: CLEAN_CONTROLS.length,
        rate: falsePositives / CLEAN_CONTROLS.length,
      },
    }
    // The measurement itself is the deliverable — recorded in output.
    console.log(`RC404-GRAMMAR-CORPUS ${JSON.stringify(summary)}`)
    for (const key of errorTypes) {
      expect(results[key].total).toBe(GRAMMAR_CORPUS[key].length)
      expect(results[key].detected).toBeGreaterThanOrEqual(0)
      expect(results[key].rate).toBeGreaterThanOrEqual(0)
      expect(results[key].rate).toBeLessThanOrEqual(1)
    }
    expect(summary.overallDetection.total).toBe(errorTotal)
    expect(summary.cleanFalsePositives.total).toBe(CLEAN_CONTROLS.length)
  }, 180_000)

  it('discloses the engine limits where the product surfaces them', () => {
    expect(GRAMMAR_ENGINE_LIMITS).toContain('Harper')
    expect(GRAMMAR_ENGINE_LIMITS).toContain('not "error-free"')
    expect(GRAMMAR_ENGINE_LIMITS).toContain('never auto-applied')
    // Refreshed after owner call #2: the disclosure covers both layers —
    // the deep layer's blind-corpus rates and the Harper floor's limits
    // when the sidecars are not running.
    expect(GRAMMAR_ENGINE_LIMITS).toContain('LanguageTool')
    expect(GRAMMAR_ENGINE_LIMITS).toContain('blind corpus')
    expect(GRAMMAR_ENGINE_LIMITS).toContain('94%')
    expect(GRAMMAR_ENGINE_LIMITS).toContain('51%')
  })
})
