// Core topics for the main secondary-school exam subjects, so a practice paper covers
// what is actually examined instead of whatever the AI thinks of first. These are the
// topic headings shared by the WAEC, NECO and JAMB (UTME) syllabuses; the papers
// differ in depth, which the generator is told about separately.

export interface Subject {
  name: string
  aliases: string[]
  topics: string[]
  /** Extra guidance for subjects where the topic list alone is not enough. */
  note?: string
}

export const SUBJECTS: Subject[] = [
  {
    name: 'English Language', aliases: ['english', 'use of english', 'eng'],
    topics: ['Comprehension', 'Summary', 'Lexis and structure', 'Synonyms', 'Antonyms', 'Idioms and figurative expressions', 'Sentence completion', 'Concord (subject-verb agreement)', 'Tenses', 'Prepositions and phrasal verbs', 'Vowel sounds', 'Consonant sounds', 'Word stress and intonation', 'Rhymes', 'Spelling', 'Punctuation'],
    note: 'For comprehension or summary questions, include the short passage inside the question.',
  },
  {
    name: 'Mathematics', aliases: ['maths', 'math', 'general mathematics', 'gen maths'],
    topics: ['Number bases', 'Fractions, decimals and approximation', 'Indices, logarithms and surds', 'Sets and Venn diagrams', 'Polynomials and factorisation', 'Variation', 'Inequalities', 'Arithmetic and geometric progressions', 'Binary operations', 'Matrices and determinants', 'Euclidean geometry (angles, triangles, circles)', 'Mensuration (areas and volumes)', 'Loci and constructions', 'Coordinate geometry', 'Trigonometry (including bearings, angles of elevation)', 'Differentiation', 'Integration', 'Statistics (mean, median, mode, charts)', 'Probability', 'Permutations and combinations'],
  },
  {
    name: 'Further Mathematics', aliases: ['further maths', 'further math', 'f maths'],
    topics: ['Sets and logic', 'Surds', 'Functions', 'Polynomials and remainder theorem', 'Partial fractions', 'Indices and logarithms', 'Permutations and combinations', 'Binomial theorem', 'Sequences and series', 'Matrices and determinants', 'Trigonometry', 'Coordinate geometry and conic sections', 'Differentiation', 'Integration', 'Vectors', 'Statics', 'Dynamics', 'Probability', 'Statistics'],
  },
  {
    name: 'Physics', aliases: ['phy'],
    topics: ['Measurements and units', 'Scalars and vectors', 'Motion and equations of motion', 'Projectiles', 'Newton’s laws and momentum', 'Work, energy and power', 'Friction', 'Simple machines', 'Elasticity and Hooke’s law', 'Pressure', 'Density, upthrust and Archimedes’ principle', 'Temperature and thermometers', 'Thermal expansion', 'Gas laws', 'Heat capacity and latent heat', 'Waves', 'Sound', 'Reflection and refraction of light', 'Lenses and optical instruments', 'Electrostatics', 'Current electricity and Ohm’s law', 'Magnetism and electromagnetic induction', 'Atomic and nuclear physics', 'Radioactivity'],
  },
  {
    name: 'Chemistry', aliases: ['chem'],
    topics: ['Separation of mixtures', 'Atomic structure', 'Periodic table and periodicity', 'Chemical bonding', 'Kinetic theory and gas laws', 'Mole concept and stoichiometry', 'Water, hardness and solubility', 'Acids, bases and salts', 'Oxidation and reduction', 'Electrolysis', 'Energy changes in reactions', 'Rates of reaction', 'Chemical equilibrium', 'Non-metals and their compounds (hydrogen, oxygen, nitrogen, sulphur, chlorine, carbon)', 'Metals and their compounds', 'Hydrocarbons', 'Alkanols, alkanoic acids and esters', 'Polymers', 'Environmental chemistry and pollution'],
  },
  {
    name: 'Biology', aliases: ['bio'],
    topics: ['Characteristics of living things', 'Cell structure and organisation', 'Diffusion, osmosis and active transport', 'Classification of living things', 'Photosynthesis and plant nutrition', 'Nutrition in animals', 'Transport in plants and animals', 'Respiration', 'Excretion', 'Support and movement', 'Reproduction in plants and animals', 'Growth', 'Nervous and hormonal coordination', 'Sense organs', 'Ecosystems, food chains and webs', 'Pollution and conservation', 'Genetics and heredity', 'Variation', 'Evolution', 'Adaptation'],
  },
  {
    name: 'Agricultural Science', aliases: ['agric', 'agriculture', 'agricultural'],
    topics: ['Importance of agriculture', 'Agricultural ecology', 'Soil formation and properties', 'Soil fertility and fertilisers', 'Farm tools and machinery', 'Crop production', 'Crop pests, diseases and weeds', 'Forestry', 'Animal production', 'Animal nutrition', 'Animal health', 'Fisheries', 'Agricultural economics and extension', 'Land use', 'Farm records'],
  },
  {
    name: 'Economics', aliases: ['econs', 'eco'],
    topics: ['Scarcity, choice and opportunity cost', 'Economic systems', 'Demand and supply', 'Elasticity', 'Price determination and control', 'Theory of production', 'Costs and revenue', 'Market structures', 'National income', 'Money and inflation', 'Banks and the Central Bank of Nigeria', 'Public finance and taxation', 'Population and labour', 'Agriculture in Nigeria', 'Industrialisation', 'International trade and balance of payments', 'Economic development and planning', 'Business organisations', 'Petroleum and the Nigerian economy', 'ECOWAS, AU and economic groupings'],
  },
  {
    name: 'Commerce', aliases: [],
    topics: ['Occupation and production', 'Home and foreign trade', 'Retail and wholesale trade', 'Documents and terms of trade', 'Aids to trade', 'Transport', 'Communication', 'Insurance', 'Banking', 'Warehousing', 'Advertising', 'Business units (sole trader, partnership, companies)', 'Stock exchange', 'Consumer protection', 'Business finance', 'Marketing', 'Computers in business'],
  },
  {
    name: 'Financial Accounting', aliases: ['accounting', 'accounts', 'principles of accounts', 'account'],
    topics: ['Purpose of accounting', 'Double entry', 'Books of original entry', 'Ledgers and the trial balance', 'Cash book and bank reconciliation', 'Petty cash', 'Final accounts (trading, profit and loss, balance sheet)', 'Accruals, prepayments and bad debts', 'Depreciation', 'Control accounts', 'Incomplete records', 'Partnership accounts', 'Company accounts', 'Non-profit organisations', 'Manufacturing accounts', 'Departmental and branch accounts', 'Public sector accounting', 'Ratio analysis'],
  },
  {
    name: 'Government', aliases: ['govt'],
    topics: ['Power, authority, legitimacy and sovereignty', 'Forms of government', 'Constitutions', 'Separation of powers and checks and balances', 'Organs of government', 'Federalism', 'Citizenship and rights', 'Political parties and pressure groups', 'Elections and electoral systems', 'Public opinion', 'Civil service and public corporations', 'Local government', 'Pre-colonial systems (Hausa-Fulani, Yoruba, Igbo)', 'Colonial rule in Nigeria', 'Nationalism and independence', 'Constitutional development in Nigeria (1922–1999)', 'Military rule', 'Nigeria’s foreign policy', 'International organisations (UN, AU, ECOWAS, Commonwealth)'],
  },
  {
    name: 'Civic Education', aliases: ['civic'],
    topics: ['Values (honesty, integrity, discipline)', 'Citizenship', 'Human rights', 'Rule of law', 'Democracy', 'The constitution', 'Political apathy', 'Popular participation', 'Drug abuse', 'Cultism', 'Human trafficking', 'HIV/AIDS', 'Public service', 'Road safety', 'Inter-personal relationships'],
  },
  {
    name: 'Geography', aliases: ['geo'],
    topics: ['The earth and the solar system', 'Latitude, longitude and time', 'Maps and map reading', 'Rocks', 'Landforms', 'Weathering and erosion', 'Rivers, lakes and coastal landforms', 'Weather and climate', 'Vegetation zones', 'Soils', 'Population', 'Settlement', 'Transport and communication', 'Agriculture', 'Industry', 'Trade', 'Geography of Nigeria', 'Africa and ECOWAS'],
  },
  {
    name: 'Literature in English', aliases: ['literature', 'lit', 'lit in english'],
    topics: ['Literary terms', 'Figures of speech', 'Drama: types and features', 'Prose: types and narrative techniques', 'Poetry: types and devices', 'Characterisation', 'Theme', 'Setting', 'Plot and structure', 'Point of view'],
    note: 'Set texts change every few years. Unless the student names a text, test literary appreciation and short unseen extracts printed inside the question, not plots of specific novels.',
  },
  {
    name: 'Christian Religious Studies', aliases: ['crs', 'crk', 'christian religious knowledge'],
    topics: ['Creation', 'Sovereignty of God', 'Leadership (Moses, Joshua, Deborah)', 'Kingship (Saul, David, Solomon)', 'Divine providence', 'Prophets (Elijah, Amos, Hosea, Isaiah, Jeremiah)', 'Birth and ministry of Jesus', 'Parables', 'Miracles', 'Death and resurrection of Jesus', 'The early church', 'Paul’s missionary journeys', 'Teachings of Paul', 'Christian living (James, Peter)'],
  },
  {
    name: 'Islamic Studies', aliases: ['irs', 'irk', 'islamic religious studies', 'islamic religious knowledge'],
    topics: ['Revelation and compilation of the Qur’an', 'Hadith', 'Tawhid', 'Articles of faith (Iman)', 'Pillars of Islam', 'Salat', 'Zakat', 'Sawm', 'Hajj', 'Sirah: Makkah period', 'Sirah: Madinah period', 'The rightly guided caliphs', 'Sources of Shari’ah', 'Marriage, divorce and inheritance', 'Islamic moral teachings', 'Spread of Islam in West Africa'],
  },
]

const EXAMS = ['WAEC', 'NECO', 'JAMB', 'Post-UTME', 'NABTEB'] as const

const words = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `

export interface SyllabusMatch {
  exam: string | null
  subject: Subject
  /** True when the student only named the subject, so the paper should spread across the syllabus. */
  broad: boolean
}

/** Find the subject a study request is about, and whether the student narrowed it to particular topics. */
export function matchSyllabus(request: string): SyllabusMatch | null {
  const text = words(request)
  const exam = EXAMS.find((e) => text.includes(words(e))) ?? null
  // Longest names first, so "further mathematics" wins over "mathematics".
  const names = SUBJECTS.flatMap((s) => [s.name, ...s.aliases].map((n) => ({ s, n }))).sort((a, b) => b.n.length - a.n.length)
  const hit = names.find(({ n }) => text.includes(words(n)))
  if (!hit) return null
  let rest = text.replace(words(hit.n), ' ')
  rest = rest.replace(/ \d+ /g, ' ')
  for (const e of [...EXAMS, 'university exams', 'exam', 'exams', 'practice', 'past questions', 'questions', 'general', 'all topics', 'full syllabus', 'syllabus', 'mixed', 'revision', 'daily', 'drill', 'day', 'and']) rest = rest.replaceAll(words(e), ' ')
  return { exam, subject: hit.s, broad: rest.trim().length < 3 }
}

/** Split a syllabus into one share of topics per question batch, in a random order each paper. */
export function topicsForBatches(subject: Subject, batches: number, random: () => number = Math.random): string[][] {
  const shuffled = [...subject.topics]
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
  }
  // Each batch of five questions covers up to five different topics.
  const per = Math.min(5, Math.max(1, Math.floor(shuffled.length / batches)))
  return Array.from({ length: batches }, (_, b) => shuffled.slice(b * per, b * per + per))
}
