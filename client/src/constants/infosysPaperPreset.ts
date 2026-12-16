/* ── Infosys Completed Test Paper 1 Preset + Coding Challenges ──────────────────
 * 60 questions across 7 sections from Infosys Completed Test Paper 1 (120 mins)
 * + 3 Coding Assessment problems (30 mins) with runnable starter/solution code.
 */

export interface InfosysPresetSection {
  name: string;
  type: 'mcq' | 'coding' | 'aptitude' | 'essay' | 'hybrid';
  marks: number;
  duration_minutes: number;
  instructions: string;
}

export interface InfosysPresetQuestion {
  question_text: string;
  option_a: string;
  option_b: string;
  option_c: string;
  option_d: string;
  correct_answer: string;
  marks: number;
  difficulty: 'Easy' | 'Medium' | 'Hard';
  topic: string;
  section: string;
  question_type: 'mcq' | 'coding' | 'aptitude' | 'diagram' | 'essay';
  explanation?: string;
  diagram_url?: string;
  word_limit_min?: number;
  word_limit_max?: number;
  starter_code?: string;
  test_cases?: Array<{
    id: string;
    input_text: string;
    expected_output: string;
    is_hidden: boolean;
    marks: number;
  }>;
  valid: true;
  errors: string[];
}

const svgUri = (svg: string) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(svg.trim())}`;

const DIAGRAM_PIE_CHART = svgUri(`
<svg xmlns="http://www.w3.org/2000/svg" width="480" height="250" viewBox="0 0 480 250" style="font-family:Arial,sans-serif;background:#ffffff">
  <text x="240" y="22" text-anchor="middle" font-size="13" font-weight="700" fill="#0f172a">Mahindra Motors Utility Vehicles (2019 — 5 Months = 60% of Year)</text>
  <g transform="translate(150,136)">
    <circle r="84" fill="#e2e8f0"/>
    <!-- Jan 18%: 0 to 64.8 deg -->
    <path d="M0,0 L0,-84 A84,84 0 0,1 76,-36 Z" fill="#2563EB"/>
    <!-- Mar 21%: 64.8 to 140.4 deg -->
    <path d="M0,0 L76,-36 A84,84 0 0,1 53.5,64.8 Z" fill="#10B981"/>
    <!-- May 24%: 140.4 to 226.8 deg -->
    <path d="M0,0 L53.5,64.8 A84,84 0 0,1 -61.2,57.5 Z" fill="#F59E0B"/>
    <!-- Jul 15%: 226.8 to 280.8 deg -->
    <path d="M0,0 L-61.2,57.5 A84,84 0 0,1 -82.5,-15.7 Z" fill="#EF4444"/>
    <!-- Aug 22%: 280.8 to 360 deg -->
    <path d="M0,0 L-82.5,-15.7 A84,84 0 0,1 0,-84 Z" fill="#8B5CF6"/>
    <circle r="28" fill="#ffffff"/>
    <text x="0" y="4" text-anchor="middle" font-size="11" font-weight="700" fill="#334155">100%</text>
  </g>
  <g transform="translate(275,62)" font-size="12" fill="#0f172a" font-weight="600">
    <rect x="0" y="0" width="14" height="14" rx="3" fill="#2563EB"/><text x="22" y="12">January — 18%</text>
    <rect x="0" y="28" width="14" height="14" rx="3" fill="#10B981"/><text x="22" y="40">March — 21%</text>
    <rect x="0" y="56" width="14" height="14" rx="3" fill="#F59E0B"/><text x="22" y="68">May — 24%</text>
    <rect x="0" y="84" width="14" height="14" rx="3" fill="#EF4444"/><text x="22" y="96">July — 15%</text>
    <rect x="0" y="112" width="14" height="14" rx="3" fill="#8B5CF6"/><text x="22" y="124">August — 22%</text>
  </g>
</svg>
`);

const DIAGRAM_PUZZLE_1 = svgUri(`
<svg xmlns="http://www.w3.org/2000/svg" width="360" height="160" viewBox="0 0 360 160" style="font-family:Arial,sans-serif;background:#ffffff">
  <text x="180" y="20" text-anchor="middle" font-size="12" font-weight="700" fill="#0f172a">Find the missing value (?)</text>
  <g transform="translate(30,32)" font-size="15" font-weight="700" text-anchor="middle" fill="#0f172a">
    <rect x="0" y="0" width="300" height="114" fill="none" stroke="#1e293b" stroke-width="2"/>
    <line x1="75" y1="0" x2="75" y2="114" stroke="#64748b" stroke-width="1.5"/>
    <line x1="150" y1="0" x2="150" y2="114" stroke="#64748b" stroke-width="1.5"/>
    <line x1="225" y1="0" x2="225" y2="114" stroke="#64748b" stroke-width="1.5"/>
    <line x1="0" y1="38" x2="300" y2="38" stroke="#64748b" stroke-width="1.5"/>
    <line x1="0" y1="76" x2="300" y2="76" stroke="#64748b" stroke-width="1.5"/>
    <text x="37.5" y="24">169</text><text x="112.5" y="24">64</text><text x="187.5" y="24">81</text><text x="262.5" y="24" fill="#2563EB">30</text>
    <text x="37.5" y="62">625</text><text x="112.5" y="62" fill="#DC2626">?</text><text x="187.5" y="62">49</text><text x="262.5" y="62" fill="#2563EB">50</text>
    <text x="37.5" y="100">1296</text><text x="112.5" y="100">576</text><text x="187.5" y="100">100</text><text x="262.5" y="100" fill="#2563EB">70</text>
  </g>
</svg>
`);

const DIAGRAM_PUZZLE_2 = svgUri(`
<svg xmlns="http://www.w3.org/2000/svg" width="460" height="165" viewBox="0 0 460 165" style="font-family:Arial,sans-serif;background:#ffffff">
  <text x="230" y="20" text-anchor="middle" font-size="12" font-weight="700" fill="#0f172a">Find the missing center value (?)</text>
  <g transform="translate(20,34)" font-size="15" font-weight="700" text-anchor="middle" fill="#0f172a">
    <polygon points="65,10 10,110 120,110" fill="#f8fafc" stroke="#1e293b" stroke-width="2"/>
    <text x="65" y="80" fill="#2563EB">28</text><text x="26" y="102">2</text><text x="104" y="102">3</text>
    <polygon points="210,10 155,110 265,110" fill="#f8fafc" stroke="#1e293b" stroke-width="2"/>
    <text x="210" y="80" fill="#2563EB">50</text><text x="171" y="102">4</text><text x="249" y="102">5</text>
    <polygon points="355,10 300,110 410,110" fill="#f8fafc" stroke="#1e293b" stroke-width="2"/>
    <text x="355" y="80" fill="#DC2626">?</text><text x="316" y="102">3</text><text x="394" y="102">5</text>
  </g>
</svg>
`);

const DIAGRAM_PUZZLE_3 = svgUri(`
<svg xmlns="http://www.w3.org/2000/svg" width="470" height="175" viewBox="0 0 470 175" style="font-family:Arial,sans-serif;background:#ffffff">
  <text x="235" y="20" text-anchor="middle" font-size="12" font-weight="700" fill="#0f172a">Diamond Puzzle (Top-Left, Top-Right, Center, Bottom-Left, Bottom-Right)</text>
  <g transform="translate(15,32)" font-size="14" font-weight="700" text-anchor="middle" fill="#0f172a">
    <polygon points="65,8 122,65 65,122 8,65" fill="#f8fafc" stroke="#1e293b" stroke-width="2"/>
    <text x="34" y="30">3</text><text x="96" y="30">9</text><text x="65" y="70" fill="#2563EB">7</text><text x="34" y="112">81</text><text x="96" y="112">5</text>
    <polygon points="220,8 277,65 220,122 163,65" fill="#f8fafc" stroke="#1e293b" stroke-width="2"/>
    <text x="189" y="30">2</text><text x="251" y="30">8</text><text x="220" y="70" fill="#2563EB">4</text><text x="189" y="112">64</text><text x="251" y="112">6</text>
    <polygon points="375,8 432,65 375,122 318,65" fill="#f8fafc" stroke="#1e293b" stroke-width="2"/>
    <text x="344" y="30">4</text><text x="406" y="30">7</text><text x="375" y="70" fill="#DC2626">?</text><text x="344" y="112">49</text><text x="406" y="112">5</text>
  </g>
</svg>
`);

const DIAGRAM_PUZZLE_4 = svgUri(`
<svg xmlns="http://www.w3.org/2000/svg" width="420" height="160" viewBox="0 0 420 160" style="font-family:Arial,sans-serif;background:#ffffff">
  <text x="210" y="20" text-anchor="middle" font-size="12" font-weight="700" fill="#0f172a">Find the missing number (?) in the matrix</text>
  <g transform="translate(30,32)" font-size="15" font-weight="700" text-anchor="middle" fill="#0f172a">
    <rect x="0" y="0" width="360" height="114" fill="none" stroke="#1e293b" stroke-width="2"/>
    <line x1="60" y1="0" x2="60" y2="114" stroke="#64748b" stroke-width="1.5"/>
    <line x1="120" y1="0" x2="120" y2="114" stroke="#64748b" stroke-width="1.5"/>
    <line x1="180" y1="0" x2="180" y2="114" stroke="#64748b" stroke-width="1.5"/>
    <line x1="240" y1="0" x2="240" y2="114" stroke="#64748b" stroke-width="1.5"/>
    <line x1="300" y1="0" x2="300" y2="114" stroke="#64748b" stroke-width="1.5"/>
    <line x1="0" y1="38" x2="360" y2="38" stroke="#64748b" stroke-width="1.5"/>
    <line x1="0" y1="76" x2="360" y2="76" stroke="#64748b" stroke-width="1.5"/>
    <text x="30" y="24">1</text><text x="90" y="24">2</text><text x="150" y="24">3</text><text x="210" y="24">2</text><text x="270" y="24">10</text><text x="330" y="24">12</text>
    <text x="30" y="62">2</text><text x="90" y="62">5</text><text x="150" y="62">12</text><text x="210" y="62">10</text><text x="270" y="62">16</text><text x="330" y="62">13</text>
    <text x="30" y="100">1</text><text x="90" y="100">2</text><text x="150" y="100">1</text><text x="210" y="100" fill="#DC2626">?</text><text x="270" y="100">10</text><text x="330" y="100">24</text>
  </g>
</svg>
`);

export const INFOSYS_SECTIONS: InfosysPresetSection[] = [
  { name: '01 Reasoning Ability', type: 'aptitude', marks: 15, duration_minutes: 25, instructions: '15 questions | 15 marks | 25 minutes. Analytical reasoning, data sufficiency, and visual charts.' },
  { name: '02 Technical Ability', type: 'mcq', marks: 10, duration_minutes: 35, instructions: '10 questions | 10 marks | 35 minutes. Quantitative and mathematical problem solving.' },
  { name: '03 Verbal Ability', type: 'mcq', marks: 20, duration_minutes: 20, instructions: '20 questions | 20 marks | 20 minutes. Reading comprehension, error spotting, parajumbles, and vocabulary.' },
  { name: '04 Pseudocode', type: 'mcq', marks: 10, duration_minutes: 10, instructions: '5 questions | 10 marks | 10 minutes. Assume left-to-right operand evaluation, truncating integer division, and short-circuit logic.' },
  { name: '05 Numerical Puzzle', type: 'aptitude', marks: 10, duration_minutes: 10, instructions: '4 questions | 10 marks | 10 minutes. Identify patterns inside grids, triangles, and diamonds.' },
  { name: '06 English Grammar', type: 'mcq', marks: 10, duration_minutes: 10, instructions: '5 questions | 10 marks | 10 minutes. Tenses, subject-verb agreement, articles, and modifiers.' },
  { name: '07 English Writing', type: 'essay', marks: 0, duration_minutes: 10, instructions: '1 essay | Marks: NA (5-level rubric) | 10 minutes. Write a structured formal essay within 150-200 words.' },
];

export const INFOSYS_CODING_SECTION: InfosysPresetSection = {
  name: '08 Coding Assessment',
  type: 'coding',
  marks: 30,
  duration_minutes: 30,
  instructions: '3 programming problems | 30 marks | 30 minutes. Write clean code reading stdin and test with public/custom inputs.',
};

const defaultMarksForSection = (section: string): number => {
  if (section.startsWith('04')) return 2;
  if (section.startsWith('05')) return 2.5;
  if (section.startsWith('06')) return 2;
  if (section.startsWith('07')) return 0;
  return 1;
};

const q = (
  section: string,
  topic: string,
  question_type: InfosysPresetQuestion['question_type'],
  question_text: string,
  a: string,
  b: string,
  c: string,
  d: string,
  ans: 'A' | 'B' | 'C' | 'D',
  explanation?: string,
  diagram_url?: string,
  marksOverride?: number
): InfosysPresetQuestion => ({
  section,
  topic,
  question_type,
  question_text,
  option_a: a,
  option_b: b,
  option_c: c,
  option_d: d,
  correct_answer: ans,
  marks: marksOverride !== undefined ? marksOverride : defaultMarksForSection(section),
  difficulty: 'Medium',
  ...(explanation ? { explanation } : {}),
  ...(diagram_url ? { diagram_url } : {}),
  valid: true,
  errors: [],
});

export const INFOSYS_PDF_60_QUESTIONS: InfosysPresetQuestion[] = [
  // ── 01 Reasoning Ability (15 Qs) ──
  q('01 Reasoning Ability', 'Direction & Distance', 'aptitude', 'Two cars start from the opposite places of a main road, 150 km apart. First car runs for 25 km and takes a right turn and then runs 15 km. It then turns left and then runs for another 25 km and then takes the direction back to reach the main road. In the meantime, due to minor breakdown the other car has run only 35 km along the main road. What would be the distance between two cars at this point?', '65 km', '80 km', '75 km', '90 km', 'A', '150 - 25 - 25 - 35 = 65 km.'),
  q('01 Reasoning Ability', 'Clocks', 'aptitude', 'A watch which gains uniformly is slow 9 minutes on Monday 3 a.m. and is 4 minutes fast on Friday 11 a.m. When does it show the correct time?', '3 a.m. on Friday', '2 a.m. on Wednesday', '2 a.m. on Thursday', '3 a.m. on Thursday', 'D', '104 hours x 9/13 = 72 hours; Monday 3 AM + 72 hours = Thursday 3 AM.'),
  q('01 Reasoning Ability', 'Statement & Assumptions', 'aptitude', 'Directions: In each question below is given a statement followed by two assumptions numbered I and II. Decide which assumption is implicit.\nStatement: A warning in a train compartment - "To stop train, pull chain. Penalty for improper use Rs. 500."\nAssumptions:\nI. Some people misuse the alarm chain.\nII. On certain occasions, people may want to stop a running train.', 'If only assumption I is implicit.', 'If only assumption II is implicit.', 'If neither I nor II is implicit.', 'If both I and II are implicit.', 'D', 'Both assumptions are implicit in the warning.'),
  q('01 Reasoning Ability', 'Data Sufficiency', 'aptitude', 'Question: Who is the tallest among the brothers A, B, C, and D?\nStatements:\nI. C is shorter than only B.\nII. D is taller than only A.', 'Statement I alone is sufficient', 'Statement II alone is sufficient', 'Both Statement I and Statement II together are sufficient', 'Both Statement I and Statement II even together are not sufficient', 'A', 'C is shorter than only B, so B is tallest.'),
  q('01 Reasoning Ability', 'Data Sufficiency', 'aptitude', 'Question: Z is in which direction with respect to T?\nI. T is south of A & south east of B.\nII. Z is east of B & A.', 'Statement I alone is sufficient', 'Statement II alone is sufficient', 'Both Statement I and Statement II together are sufficient', 'Both Statement I and Statement II even together are not sufficient', 'C', 'Together Z is northeast of T.'),
  q('01 Reasoning Ability', 'Data Interpretation (Pie Chart)', 'diagram', "Directions: Study the pie chart carefully and answer the question.\nMahindra Motors' production of Utility Vehicles for five months is given for 2019 (SUV and MUV). In March, 900 more Utility Vehicles were produced than in July. Number of Utility Vehicles produced in these five months were 60% of total production in 2019.\nHow many Utility vehicles were produced in other than these five months?", '15000', '25000', '40000', '10000', 'D', '6% = 900; five-month total = 15,000; remaining 40% of 25,000 = 10,000.', DIAGRAM_PIE_CHART),
  q('01 Reasoning Ability', 'Odd One Out', 'aptitude', 'Find the odd One Out (Words):', 'Kennel', 'Stable', 'Look', 'Den', 'C', 'Look is not an animal shelter.'),
  q('01 Reasoning Ability', 'Letter Classification', 'aptitude', 'Find the Odd One Out (Letter Groups):', 'FUGT', 'KPLO', 'DWEV', 'CWDX', 'D', 'Source key D.'),
  q('01 Reasoning Ability', 'Analogy', 'aptitude', 'GLOW : FJNU :: PTEL : ?', 'ORFN', 'ORDJ', 'ORJD', 'OPNF', 'B', 'Alternate letters decrease by 1 and 2: PTEL -> ORDJ.'),
  q('01 Reasoning Ability', 'Number Series', 'aptitude', 'Find the missing number in the series:\n1357, 3085, 5282, 8026, ?', '9961', '10441', '11321', '11401', 'D', 'Differences are 12^3, 13^3, 14^3, 15^3; next = 11401.'),
  q('01 Reasoning Ability', 'Blood Relations', 'aptitude', 'A family consists of six members P, Q, R, S, T and U. There are two married couples. Q is a doctor, and the father of T. U is grandfather of R and is a contractor. S is grandmother of T and is a housewife. There is one doctor, one contractor, one nurse, one housewife and two students in the family. Which of the following is definitely a group of male members?', 'QUP', 'UT', 'QU', 'QUT', 'C', 'Q and U are explicitly male.'),
  q('01 Reasoning Ability', 'Coding-Decoding', 'aptitude', "In a code language, 'revenue exceeds expectation' is coded as 'rz en ds'. 'money ahead instruments' is coded as 'ad mg is'. 'other transaction ahead' is coded as 'tn ad or'. 'instruments exceeds other' is coded as 'en is tn'. What could be the possible code for 'other money orange'?", 'tn mg ki', 'ma ad is', 'ad is fn', 'en ds ra', 'A', 'other = tn; money = mg; orange may be ki.'),
  q('01 Reasoning Ability', 'Coded Blood Relations', 'aptitude', 'If A + B means A is the father of B. If A x B means A is the sister of B. If A $ B means A is the wife of B. If A % B means A is the mother of B. If A / B means A is the son of B. Which among the following expressions is true if Y is the son of X is definitely false?', 'W $ X + L + Y + T', 'W % L x T x Y / X', 'W + L x T x Y / X', 'X + L x T x Y / W', 'A', 'Y is the child of L, not X, in A.'),
  q('01 Reasoning Ability', 'Syllogism', 'aptitude', 'Statements: All laptops are tablets. Some tablets are mobiles. Some mobiles are televisions.\nConclusions:\nI. Some televisions are tablets.\nII. Some mobiles are laptops.', 'If only conclusion I follows', 'If only conclusion II follows', 'If either conclusion I or conclusion II follows', 'If neither conclusion I nor conclusion II follows', 'D', 'Neither conclusion is logically necessary.'),
  q('01 Reasoning Ability', 'Coding-Decoding', 'aptitude', "In a certain code 'TEMPORAL' is written as 'OLDSMBSP', then how is 'CONSIDER' written in that code?", 'RMNBSFEJ', 'BNMRSFEJ', 'RMNBJEFS', 'TOPDQDCH', 'A', 'Reverse each half; decrease first half letters by 1 and increase second half by 1.'),

  // ── 02 Technical Ability (10 Qs) ──
  q('02 Technical Ability', 'Mensuration', 'mcq', 'The ratio of radii of two right circular cylinders is 6:7 and their heights are in the ratio 5:9. The ratio of their respective curved surface areas is:', '14:15', '17:19', '23:29', '10:21', 'D', '6x5 : 7x9 = 10:21.'),
  q('02 Technical Ability', 'Permutations', 'mcq', 'In how many ways can the 7 letters A, B, C, D, E, F and G be arranged so that C and E are never together?', '5040', '6480', '3600', '1440', 'C', '7! - 2x6! = 3600.'),
  q('02 Technical Ability', 'Profit & Loss', 'mcq', 'The cost price of 10 articles is equal to the selling price of 9 articles. Find the profit percent.', '101/9%', '100/9%', '102/9%', '103/9%', 'B', 'Profit = (10/9 - 1) x 100 = 100/9%.'),
  q('02 Technical Ability', 'Speed & Distance', 'mcq', 'Rohit and Rahul start from the same point and move away from each other at right angle. After 4 hours they are 80 km apart. If the speed of Rohit is 4 kmph more than Rahul, what is the speed of Rohit?', '16 kmph', '20 kmph', '12 kmph', 'None', 'A', 'Speeds 12 and 16 satisfy 12^2 + 16^2 = 20^2.'),
  q('02 Technical Ability', 'Time & Work', 'mcq', 'Abhimanyu and Supreet can together finish a work in 50 days. They worked together for 35 days and then Supreet left. After another 21 days, Abhimanyu finished the remaining work. In how many days Abhimanyu alone can finish the work?', '70 days', '75 days', '80 days', '60 days', 'A', 'Remaining work 15/50; 21 / (15/50) = 70 days.'),
  q('02 Technical Ability', 'HCF & LCM', 'mcq', 'If the sum of two numbers is 55 and the H.C.F. and L.C.M of these numbers are 5 and 120 respectively, then the sum of the reciprocals of the numbers is equal to:', '55/601', '601/55', '11/120', '120/11', 'C', 'Product = 5x120 = 600; sum of reciprocals = 55/600 = 11/120.'),
  q('02 Technical Ability', 'Divisibility', 'mcq', 'Which of the following numbers is exactly divisible by 24?', '35718', '63810', '537804', '3125736', 'D', '3125736 is divisible by 3 and 8.'),
  q('02 Technical Ability', 'Compound Interest & Instalments', 'mcq', 'The cash price of a television is Rs. 4022. A customer paid Rs. 1500 in cash and promised to pay the remaining money in 3 monthly equal instalments at the rate of 5% per annum compound interest. What is the value of each instalment? Assume monthly compounding and payments at the end of each month.', 'Rs. 847.68', 'Rs. 903.33', 'Rs. 928.30', 'Rs. 940.50', 'A', 'Monthly rate = 0.05/12; instalment = 2522r / [1 - (1+r)^-3] = Rs. 847.68.'),
  q('02 Technical Ability', 'Quadratic Equations', 'mcq', 'Find the relation between x and y values:\nI. 2x^2 - 19x + 42 = 0\nII. 20y^2 - 89y + 99 = 0', 'If x>y', 'If x<y', 'If x >= y', 'If x <= y', 'A', 'x roots 3.5 and 6; y roots 2.2 and 2.25; hence x > y.'),
  q('02 Technical Ability', 'Geometric Progression', 'mcq', 'Which term of the G.P. 5, 10, 20, 40, ... is 1280?', '8th', '9th', '10th', '11th', 'B', '5 x 2^8 = 1280; ninth term.'),

  // ── 03 Verbal Ability (20 Qs) ──
  q('03 Verbal Ability', 'Reading Comprehension', 'mcq', 'Read the passage:\nAs enterprises adopt artificial intelligence and automated workflows, routine software maintenance and standard data processing are increasingly handled by intelligent systems. While this shift lowers operational costs and speeds up delivery cycles, it also changes what hiring managers expect from early-career engineers. Writing functional code is still essential, yet companies place growing value on problem framing, system design, and verifying machine-generated output.\nRelying uncritically on automated tools carries its own risks. Subtle logic errors, security gaps, and flawed assumptions can slip through when developers treat generated suggestions as final answers rather than starting points. Teams that pair automation with disciplined code reviews and domain knowledge tend to catch defects early, whereas teams chasing raw speed often accumulate technical debt that slows future releases.\nReskilling helps bridge this gap, but training alone rarely sticks without supportive workflows. Engineers learn faster when organizations give them space to experiment, pair with experienced mentors, and evaluate tools honestly rather than adopting every new trend out of pressure. Sustainable productivity comes from aligning technology with clear engineering standards, not from replacing human judgment wholesale.\n\nWhat is the central argument of the passage?', 'Automated tools will soon eliminate the need for early-career software engineers.', 'Speeding up delivery cycles is more important than reducing technical debt.', 'Automation improves efficiency, but lasting productivity depends on human judgment and sound engineering practices.', 'Formal training programs are more effective than mentorship for new hires.', 'C', 'The passage balances automation with human judgment.'),
  q('03 Verbal Ability', 'Reading Comprehension', 'mcq', 'Read the passage:\nAs enterprises adopt artificial intelligence and automated workflows, routine software maintenance and standard data processing are increasingly handled by intelligent systems. While this shift lowers operational costs and speeds up delivery cycles, it also changes what hiring managers expect from early-career engineers. Writing functional code is still essential, yet companies place growing value on problem framing, system design, and verifying machine-generated output.\nRelying uncritically on automated tools carries its own risks. Subtle logic errors, security gaps, and flawed assumptions can slip through when developers treat generated suggestions as final answers rather than starting points. Teams that pair automation with disciplined code reviews and domain knowledge tend to catch defects early, whereas teams chasing raw speed often accumulate technical debt that slows future releases.\nReskilling helps bridge this gap, but training alone rarely sticks without supportive workflows. Engineers learn faster when organizations give them space to experiment, pair with experienced mentors, and evaluate tools honestly rather than adopting every new trend out of pressure. Sustainable productivity comes from aligning technology with clear engineering standards, not from replacing human judgment wholesale.\n\nAccording to the passage, what risk arises when developers treat automated suggestions as final answers?', 'Hiring managers reduce expectations for early-career engineers.', 'Hidden flaws and security issues can enter the system unnoticed.', 'Operational costs rise faster than delivery speeds.', 'Experienced mentors become less involved in code reviews.', 'B', 'Hidden logic and security flaws may go unnoticed.'),
  q('03 Verbal Ability', 'Sentence Correction', 'mcq', "Neither the project manager nor the lead developers was aware about the sudden change in the client's API requirements.", 'was aware about', 'were aware about', 'were aware of', 'was aware of', 'C', 'Nearest subject is plural; aware of is idiomatic.'),
  q('03 Verbal Ability', 'Parallelism', 'mcq', 'To improve system latency, the engineering team focused on optimizing database queries, caching frequent requests, and to reduce redundant network calls.', 'to reduce', 'reducing', 'reduced', 'the reduction of', 'B', 'Parallel gerunds: optimizing, caching, reducing.'),
  q('03 Verbal Ability', 'Sentence Correction', 'mcq', 'Choose the grammatically correct sentence (Gerund Comparison):', 'To be intelligent is more essential than being hard working.', 'Being intelligent is more important than to be hard working.', 'For one to be intelligent is more important than being hard working.', 'Being intelligent is more essential than being hard working.', 'D', 'D maintains parallel gerund phrases.'),
  q('03 Verbal Ability', 'Conditionals', 'mcq', 'Choose the grammatically correct sentence (Conditionals):', 'If he wins the prize I would be very happy.', "If he were to win the prize I'll be very happy.", 'If he was to win the prize I would be very happy.', 'If he were to win the prize I would be very happy.', 'D', 'Were to win pairs with would.'),
  q('03 Verbal Ability', 'Vocabulary', 'mcq', 'The salt spray has gradually ...... the bridge.', 'spoilt', 'ravaged', 'demolished', 'eroded', 'D', 'Eroded describes gradual wearing away.'),
  q('03 Verbal Ability', 'Vocabulary', 'mcq', 'The volcanic ...... was the cause of great devastation.', 'outburst', 'eruption', 'erosion', 'movement', 'B', 'Volcanic eruption is the standard expression.'),
  q('03 Verbal Ability', 'Para Jumbles', 'mcq', 'Rearrange sentences [P, Q, R, S] into the most logical sequence:\n1 : India has been a land\nP : but in the sense that learning has always been very highly valued\nQ : not indeed in the sense that education has been universal\nR : and the learned man has been held in higher esteem\nS : of learning throughout the ages\n6 : than the warrior or the administrator.', 'PQSR', 'RQPS', 'RSQP', 'SQPR', 'D', 'SQPR forms the coherent sentence.'),
  q('03 Verbal Ability', 'Para Jumbles', 'mcq', 'Rearrange sentences [P, Q, R, S] into the most logical sequence:\n1 : Religion has been used\nP : both as a weapon of isolation\nQ : to dull awareness\nR : about real problems\nS : and as morphia\n6 : like education, health and employment.', 'PQRS', 'PSQR', 'QPSR', 'RPQS', 'B', 'PSQR completes the parallel structure.'),
  q('03 Verbal Ability', 'One Word Substitution', 'mcq', 'Medicine given to counteract poison.', 'Antibiotic', 'Antiseptic', 'Antidote', 'Antifungal', 'C', 'An antidote counteracts poison.'),
  q('03 Verbal Ability', 'One Word Substitution', 'mcq', 'One who hates marriage.', 'Misanthrope', 'Misogamist', 'Misogynist', 'Polygamist', 'B', 'A misogamist hates marriage.'),
  q('03 Verbal Ability', 'Error Spotting', 'mcq', 'Find the part containing an error:\n"Another baffling change that I notice in him nowadays is that he avoids to speak to me."', 'Another baffling change', 'that I notice in him nowadays', 'is that he avoids', 'to speak to me', 'D', 'Avoid takes a gerund: speaking.'),
  q('03 Verbal Ability', 'Error Spotting', 'mcq', 'Find the part containing an error:\n"I asked him how could he go out if it started raining."', 'I asked him', 'how could he go', 'out if', 'it started raining', 'B', 'Indirect questions use subject before auxiliary: how he could.'),
  q('03 Verbal Ability', 'Verbal Analogy', 'mcq', 'Butterfly : Caterpillar :: Insect : ?', 'Cygnet', 'Nymph', 'Larva', 'Microbes', 'C', 'Larva is a general immature insect stage.'),
  q('03 Verbal Ability', 'Verbal Analogy', 'mcq', 'Derive : Infer :: Urge : ?', 'Protest', 'Hinder', 'Censure', 'Exhort', 'D', 'Exhort means strongly urge.'),
  q('03 Verbal Ability', 'Verbal Analogy', 'mcq', 'Wrestling : Arena :: Ice-Skating : ?', 'Track', 'Rink', 'Stadium', 'Ground', 'B', 'Ice-skating takes place in a rink.'),
  q('03 Verbal Ability', 'Sentence Completion', 'mcq', 'Although the initial prototype showed promising results, the engineering team remained _______ about scaling it before running stress tests under peak traffic.', 'jubilant', 'cautious', 'indifferent', 'Impulsive', 'B', 'Cautious fits the contrast.'),
  q('03 Verbal Ability', 'Sentence Completion', 'mcq', 'Despite repeated warnings from the cybersecurity team, several employees continued to _______ strict password guidelines, leaving internal systems exposed.', 'adhere to', 'flout', 'endorse', 'Scrutinize', 'B', 'Flout means disregard rules.'),
  q('03 Verbal Ability', 'Sentence Completion', 'mcq', 'Because the legacy software lacked proper documentation, new developers found it _______ to troubleshoot bugs without _______ senior engineers.', 'effortless ... bypassing', 'arduous ... consulting', 'trivial ... assisting', 'straightforward ... replacing', 'B', 'Arduous means difficult; consulting means seeking advice.'),

  // ── 04 Pseudocode (5 Qs) ──
  q('04 Pseudocode', 'Operators & Precedence', 'mcq', 'Assume left-to-right operand evaluation, integer division truncated toward zero, signed remainder, short-circuit logic, and standard operator precedence.\nWhat is the output of the following pseudocode?\n```text\nSet a = 5, b = 3, c = 2\nSet x = a++ * b-- / ++c + --a % b\nDisplay x, a, b, c\n```', '7 5 2 3', '6 6 2 3', '6 5 2 3', '6 5 3 3', 'C', '5x3/3 + 5%2 = 6; final a=5, b=2, c=3.'),
  q('04 Pseudocode', 'Operators & Precedence', 'mcq', 'Assume left-to-right operand evaluation, integer division truncated toward zero, signed remainder, short-circuit logic, and standard operator precedence.\nWhat is the output of the following pseudocode?\n```text\nSet a = 17, b = 5, c = 3\nSet s = a-- / b++ * c-- % ++b - --a / c\nDisplay s, a, b, c\n```', '-5 16 7 2', '-5 15 6 2', '-3 15 7 2', '-5 15 7 2', 'D', '3x3%7 - 15/2 = -5; final a=15, b=7, c=2.'),
  q('04 Pseudocode', 'Short-Circuit Logic', 'mcq', 'Assume left-to-right operand evaluation, integer division truncated toward zero, signed remainder, short-circuit logic, and standard operator precedence.\nWhat is the output of the following pseudocode?\n```text\nSet a = 2, b = 3, c = 0, d = 4\nSet r1 = a++ < b && ++c || b-- > d && d++\nSet r2 = !c + a == b && c-- > --d\nSet r3 = a-- == b > c++\nDisplay r1, r2, r3, a, c, d\n```', '1 0 1 2 1 3', '1 0 0 2 1 3', '1 1 0 2 1 3', '1 0 0 3 1 3', 'B', 'Short circuit yields r1=1, r2=0, r3=0; a=2, c=1, d=3.'),
  q('04 Pseudocode', 'Expressions', 'mcq', 'Assume left-to-right operand evaluation, integer division truncated toward zero, signed remainder, short-circuit logic, and standard operator precedence.\nWhat is the output of the following pseudocode?\n```text\nSet a = 6, b = 4, c = 2\nSet x = ((a++ + b) - (--b * c)) % (b-- + c++ * (c - --a))\nSet y = (a - b) * -(c-- - --c)\nDisplay x, y, a, b, c\n```', '1 -8 6 2 1', '1 -8 6 2 2', '4 -8 6 2 1', '1 8 6 2 1', 'A', 'Numerator 4, denominator -3, remainder 1; y=-8.'),
  q('04 Pseudocode', 'Compound Assignment', 'mcq', 'Assume left-to-right operand evaluation, integer division truncated toward zero, signed remainder, short-circuit logic, and standard operator precedence.\nWhat is the output of the following pseudocode?\n```text\nSet a = 2, b = 3, c = 4\nSet x = y = a++ + ++b * c--\nSet z = x -= y /= a++\nSet m = a - b - c++ + --a * b / c\nDisplay x, y, z, m, a, c\n```', '12 6 12 0 4 4', '12 6 12 -3 3 4', '12 6 12 0 3 4', '12 6 6 0 3 4', 'C', 'x=y=18; y=6, x=z=12; m=0, a=3, c=4.'),

  // ── 05 Numerical Puzzle (4 Qs with Visuals) ──
  q('05 Numerical Puzzle', 'Number Grid', 'diagram', 'Find the missing number:\nGrid rows: (169, 64, 81, 30) / (625, ?, 49, 50) / (1296, 576, 100, 70)', '324', '289', '441', '361', 'A', 'Square roots in each row sum to the last entry: 25 + 18 + 7 = 50 -> 18^2 = 324.', DIAGRAM_PUZZLE_1),
  q('05 Numerical Puzzle', 'Triangle Puzzle', 'diagram', 'Find the missing number:\nTriangle groups (left, right, center): (2, 3, 28), (4, 5, 50), (3, 5, ?)', '35', '45', '49', '53', 'B', 'Source key B (45).', DIAGRAM_PUZZLE_2),
  q('05 Numerical Puzzle', 'Diamond Puzzle', 'diagram', 'Find the missing number:\nDiamond groups (top-left, top-right, center, bottom-left, bottom-right): (3,9,7,81,5), (2,8,4,64,6), (4,7,?,49,5)', '1', '8', '6', '16', 'B', 'Source key B (8).', DIAGRAM_PUZZLE_3),
  q('05 Numerical Puzzle', 'Matrix Puzzle', 'diagram', 'Find the missing number:\nGrid rows: (1,2,3,2,10,12) / (2,5,12,10,16,13) / (1,2,1,?,10,24)', '5', '11', '13', '8', 'C', 'Source key C (13).', DIAGRAM_PUZZLE_4),

  // ── 06 English Grammar (5 Qs) ──
  q('06 English Grammar', 'Tenses', 'mcq', 'By the time the independent committee publishes its findings next month, the researchers ______ the disputed data for nearly three years.', 'will analyze', 'will have analyzed', 'will have been analyzing', 'have been analyzing', 'C', 'Future perfect continuous emphasizes duration.'),
  q('06 English Grammar', 'Subject-Verb Agreement', 'mcq', 'Neither the project director nor the senior analysts who were responsible for validating the financial projections ______ willing to approve the final report.', 'was', 'has been', 'were', 'is', 'C', 'Nearest subject analysts is plural.'),
  q('06 English Grammar', 'Articles', 'mcq', 'After years of research, she was appointed ______ head of the department and subsequently received ______ prestigious international award for her contribution to artificial intelligence.', 'the, a', 'a, an', 'no article, a', 'no article, an', 'C', 'Appointed head takes no article; a prestigious award.'),
  q('06 English Grammar', 'Conjunctions', 'mcq', "The consultant argued that the proposed restructuring would not only reduce operational costs ______ improve the organization's long-term financial stability.", 'but also', 'as well', 'and also', 'rather', 'A', 'Not only pairs with but also.'),
  q('06 English Grammar', 'Modifiers & Adverbs', 'mcq', "The committee found the candidate's explanation ______ convincing, despite the absence of independently verifiable evidence.", 'remarkably', 'remarkable', 'remark', 'remarked', 'A', 'An adverb modifies convincing.'),

  // ── 07 English Writing (1 Essay Q) ──
  {
    section: '07 English Writing',
    topic: 'Essay Writing',
    question_type: 'essay',
    question_text: 'Write an essay about "Impact of Hybrid Work Models". Write 150-200 words in formal English with clear paragraphs, accurate grammar and punctuation.',
    option_a: 'Essay Response',
    option_b: '-',
    option_c: '-',
    option_d: '-',
    correct_answer: 'A',
    marks: 0,
    difficulty: 'Medium',
    word_limit_min: 150,
    word_limit_max: 200,
    explanation: 'Model essay: Hybrid work models combine remote work with time spent in a shared office. They offer employees greater flexibility while allowing teams to meet in person when collaboration is important. Reduced commuting can improve work-life balance and give employees more time for focused tasks. Employers may also benefit from access to a wider talent pool and lower office costs. However, hybrid work requires careful planning. Unequal access to information, communication delays and isolation can affect employees who work remotely. Managers should establish clear expectations, evaluate performance by outcomes and ensure that everyone can participate in meetings. Reliable digital tools and secure access to company systems are equally important. A successful hybrid model balances individual flexibility with organizational needs. Regular team discussions, fair scheduling and opportunities for mentoring help maintain trust and professional development. When implemented thoughtfully, hybrid work can improve productivity and employee satisfaction without weakening teamwork. Its long-term success depends on consistent communication, inclusive policies and a willingness to adapt.',
    valid: true,
    errors: [],
  },
];

export const INFOSYS_CODING_QUESTIONS: InfosysPresetQuestion[] = [
  {
    section: '08 Coding Assessment',
    topic: 'Sliding Window / Arrays',
    question_type: 'coding',
    question_text: `Smallest Subarray with Sum >= Target

Given an integer N, a positive integer target T, and N positive integers, find the minimal length of a contiguous subarray of which the sum is greater than or equal to T. If no such subarray exists, print 0.

Input Format:
Line 1: Two space-separated integers N and T
Line 2: N space-separated integers

Output Format:
A single integer representing the minimum subarray length (or 0).

Example:
Input:
6 7
2 3 1 2 4 3
Output:
2`,
    option_a: 'Code Submission',
    option_b: '-',
    option_c: '-',
    option_d: '-',
    correct_answer: 'solve()',
    marks: 10,
    difficulty: 'Medium',
    starter_code: `import sys

def solve():
    data = list(map(int, sys.stdin.read().split()))
    if len(data) < 2:
        return
    n, target = data[0], data[1]
    nums = data[2:2 + n]
    # TODO: compute minimal contiguous subarray length with sum >= target
    print(0)

if __name__ == '__main__':
    solve()
`,
    test_cases: [
      { id: 'inf-c1-1', input_text: '6 7\n2 3 1 2 4 3', expected_output: '2', is_hidden: false, marks: 4 },
      { id: 'inf-c1-2', input_text: '4 15\n1 2 3 4', expected_output: '0', is_hidden: false, marks: 3 },
      { id: 'inf-c1-3', input_text: '5 11\n1 4 4 5 7', expected_output: '2', is_hidden: true, marks: 3 },
    ],
    explanation: 'Sliding window expands right pointer and shrinks left pointer while curr_sum >= target in O(N) time and O(1) space.',
    valid: true,
    errors: [],
  },
  {
    section: '08 Coding Assessment',
    topic: 'Stacks & Strings',
    question_type: 'coding',
    question_text: `Balanced Brackets & Maximum Nesting Depth

Given a string S consisting only of bracket characters (), [], and {}, determine whether S has valid balanced brackets. If valid, print YES followed by the maximum nesting depth achieved. Otherwise print NO.

Input Format:
Single line string S

Output Format:
YES <max_depth> OR NO

Example:
Input:
{[()]}
Output:
YES 3`,
    option_a: 'Code Submission',
    option_b: '-',
    option_c: '-',
    option_d: '-',
    correct_answer: 'solve()',
    marks: 10,
    difficulty: 'Easy',
    starter_code: `import sys

def solve():
    s = sys.stdin.read().strip()
    # TODO: print "YES <max_depth>" if brackets are balanced, else "NO"
    print("NO")

if __name__ == '__main__':
    solve()
`,
    test_cases: [
      { id: 'inf-c2-1', input_text: '{[()]}', expected_output: 'YES 3', is_hidden: false, marks: 4 },
      { id: 'inf-c2-2', input_text: '{[(])}', expected_output: 'NO', is_hidden: false, marks: 3 },
      { id: 'inf-c2-3', input_text: '((()))[]{}', expected_output: 'YES 3', is_hidden: true, marks: 3 },
    ],
    explanation: 'Use a stack for matching opening/closing pairs and track peak stack size as max nesting depth.',
    valid: true,
    errors: [],
  },
  {
    section: '08 Coding Assessment',
    topic: 'Hashing & Anagrams',
    question_type: 'coding',
    question_text: `Anagram Cluster Analytics

Given an integer N and N lowercase words, group words that are anagrams of each other and print two space-separated integers:
<total_unique_anagram_groups> <size_of_largest_group>

Input Format:
Line 1: Integer N
Line 2: N space-separated words

Output Format:
Two space-separated integers: groups max_group_size

Example:
Input:
6
eat tea tan ate nat bat
Output:
3 3`,
    option_a: 'Code Submission',
    option_b: '-',
    option_c: '-',
    option_d: '-',
    correct_answer: 'solve()',
    marks: 10,
    difficulty: 'Medium',
    starter_code: `import sys

def solve():
    tokens = sys.stdin.read().split()
    if not tokens:
        return
    n = int(tokens[0])
    words = tokens[1:1 + n]
    # TODO: print "<unique_anagram_groups> <largest_group_size>"
    print("0 0")

if __name__ == '__main__':
    solve()
`,
    test_cases: [
      { id: 'inf-c3-1', input_text: '6\neat tea tan ate nat bat', expected_output: '3 3', is_hidden: false, marks: 4 },
      { id: 'inf-c3-2', input_text: '4\nlisten silent enlist apple', expected_output: '2 3', is_hidden: false, marks: 3 },
      { id: 'inf-c3-3', input_text: '5\nabc bca cab xyz zyx', expected_output: '2 3', is_hidden: true, marks: 3 },
    ],
    explanation: 'Canonicalize each word by sorting its letters and count group sizes in O(N * K log K) time.',
    valid: true,
    errors: [],
  },
];

export const INFOSYS_ALL_QUESTIONS: InfosysPresetQuestion[] = [
  ...INFOSYS_PDF_60_QUESTIONS,
  ...INFOSYS_CODING_QUESTIONS,
];

export const INFOSYS_CODING_SOLUTIONS = {
  subarraySum: {
    title: 'Smallest Subarray with Sum >= Target',
    python: `import sys

def solve():
    data = list(map(int, sys.stdin.read().split()))
    if len(data) < 2:
        return
    n, target = data[0], data[1]
    nums = data[2:2 + n]
    left = curr = 0
    best = float('inf')
    for right, val in enumerate(nums):
        curr += val
        while curr >= target:
            best = min(best, right - left + 1)
            curr -= nums[left]
            left += 1
    print(0 if best == float('inf') else best)

if __name__ == '__main__':
    solve()
`,
    javascript: `const fs = require('fs');
const data = fs.readFileSync(0, 'utf8').trim().split(/\\s+/).map(Number);
if (data.length >= 2) {
  const n = data[0], target = data[1], nums = data.slice(2, 2 + n);
  let left = 0, curr = 0, best = Infinity;
  for (let right = 0; right < nums.length; right++) {
    curr += nums[right];
    while (curr >= target) {
      best = Math.min(best, right - left + 1);
      curr -= nums[left++];
    }
  }
  console.log(best === Infinity ? 0 : best);
}
`,
  },
  balancedBrackets: {
    title: 'Balanced Brackets & Maximum Nesting Depth',
    python: `import sys

def solve():
    s = sys.stdin.read().strip()
    match = {')': '(', ']': '[', '}': '{'}
    stack = []
    max_depth = 0
    for ch in s:
        if ch in '([{':
            stack.append(ch)
            max_depth = max(max_depth, len(stack))
        elif ch in ')]}':
            if not stack or stack[-1] != match[ch]:
                print("NO")
                return
            stack.pop()
    print(f"YES {max_depth}" if not stack else "NO")

if __name__ == '__main__':
    solve()
`,
    javascript: `const fs = require('fs');
const s = fs.readFileSync(0, 'utf8').trim();
const match = { ')': '(', ']': '[', '}': '{' };
const stack = [];
let maxDepth = 0, valid = true;
for (const ch of s) {
  if ('([{'.includes(ch)) {
    stack.push(ch);
    maxDepth = Math.max(maxDepth, stack.length);
  } else if (')]}'.includes(ch)) {
    if (!stack.length || stack.pop() !== match[ch]) { valid = false; break; }
  }
}
console.log(valid && !stack.length ? \`YES \${maxDepth}\` : 'NO');
`,
  },
  anagramAnalytics: {
    title: 'Anagram Cluster Analytics',
    python: `import sys
from collections import Counter

def solve():
    tokens = sys.stdin.read().split()
    if not tokens:
        return
    n = int(tokens[0])
    words = tokens[1:1 + n]
    groups = Counter(''.join(sorted(w)) for w in words)
    print(f"{len(groups)} {max(groups.values())}" if groups else "0 0")

if __name__ == '__main__':
    solve()
`,
    javascript: `const fs = require('fs');
const tokens = fs.readFileSync(0, 'utf8').trim().split(/\\s+/);
if (tokens.length && tokens[0]) {
  const n = Number(tokens[0]), words = tokens.slice(1, 1 + n);
  const map = new Map();
  let best = 0;
  for (const w of words) {
    const key = w.split('').sort().join('');
    const cnt = (map.get(key) || 0) + 1;
    map.set(key, cnt);
    if (cnt > best) best = cnt;
  }
  console.log(\`\${map.size} \${best}\`);
}
`,
  },
};
