/**
 * India-Fresher-First Filter v3.1 (Enhanced Dedup & Anti-Fake Shield)
 * 
 * Target Candidate Fields:
 * 1. Full-Stack / Frontend / Backend / Software Engineering (Web, React, Next.js, Node.js, Python, C++, Java)
 * 2. AI / ML / Generative AI / RAG / Computer Vision / NLP / Data Engineering
 * 
 * STRICTLY EXCLUDES:
 * - DevOps / SRE / SysAdmin / Cloud Operations
 * - Data Analytics / Business Intelligence / Data Entry / BI Analysts
 * - Telecalling / BPO / KPO / IT Support / Helpdesk / Sales / Marketing
 * - Non-Software Engineering (Mechanical, Civil, Electrical, Manufacturing, Hardware, Structural)
 * - Fake / Scam / Unpaid / Experience-Letter-Only positions / Job seeker posts / Aggregator Search Pages
 */

import { getCompensation, getPostingTime } from "./job_facts.js";

// ─── INDIAN CITIES & TECH HUBS ───────────────────────────────────────────────
const INDIA_LOCATION_MARKERS = [
  "india", "bangalore", "bengaluru", "delhi", "new delhi", "noida", "greater noida",
  "gurgaon", "gurugram", "faridabad", "ghaziabad", "delhi-ncr", "delhi ncr",
  "mumbai", "navi mumbai", "thane", "pune", "hyderabad", "secunderabad", "chennai",
  "kolkata", "ahmedabad", "gandhinagar", "jaipur", "chandigarh", "mohali", "panchkula",
  "lucknow", "kanpur", "kochi", "cochin", "thiruvananthapuram", "trivandrum", "indore",
  "bhopal", "coimbatore", "nagpur", "surat", "vadodara", "mysore", "mysuru", "bhubaneswar",
  "visakhapatnam", "vizag", "patna", "ranchi", "guwahati", "dehradun", "karnataka",
  "maharashtra", "telangana", "tamil nadu", "uttar pradesh", "haryana", "kerala",
  "gujarat", "rajasthan", "west bengal", "manesar", "sonipat", "bahadurgarh"
];

// ─── EXPLICIT FOREIGN RESTRICTIONS (instant reject even if "remote") ─────────
const FOREIGN_ONLY_RESTRICTIONS = [
  "us only", "united states only", "usa only", "us & canada", "us/canada",
  "us citizen", "us citizenship", "green card", "work authorization in the us",
  "authorized to work in the us", "eu only", "europe only", "uk only",
  "canada only", "germany only", "latam only", "north america only",
  "must reside in us", "must reside in the us", "must be in us",
  "must be located in us", "must be located in the us",
  "us timezone required", "est timezone required", "pst timezone required",
  "cst timezone required", "must be authorized to work in the united states",
  "us work authorization required", "uk work authorization",
  "eu work authorization", "right to work in the uk",
  "recht zu arbeiten", "arbeitsgenehmigung",
  "americas only", "emea only", "residents of the us",
  "us residents only", "canadian residents", "european residents"
];

// ─── FOREIGN COUNTRIES & CITIES (Instant Reject if found in location without India) ───
const FOREIGN_COUNTRIES_AND_CITIES = [
  // Countries
  "united states", "usa", "u.s.", "uk", "united kingdom", "great britain", "england", "scotland",
  "canada", "germany", "deutschland", "france", "australia", "netherlands", "holland", "ireland",
  "poland", "spain", "sweden", "switzerland", "singapore", "japan", "israel", "brazil", "mexico",
  "italy", "new zealand", "philippines", "nigeria", "kenya", "south africa", "taiwan", "china",
  "hong kong", "south korea", "norway", "denmark", "finland", "belgium", "austria", "portugal",
  "czech", "romania", "hungary", "bulgaria", "colombia", "argentina", "chile", "vietnam", "thailand",
  "indonesia", "malaysia", "uae", "dubai", "abu dhabi", "saudi arabia", "qatar", "egypt", "pakistan",

  // Major Foreign Cities & Tech Metros
  "san francisco", "new york", "nyc", "austin", "seattle", "chicago", "boston",
  "los angeles", "denver", "portland", "miami", "atlanta", "dallas", "houston",
  "washington dc", "dc metro", "bay area", "silicon valley", "palo alto",
  "mountain view", "menlo park", "cupertino", "redmond", "pittsburgh", "sunnyvale",
  "san jose", "san diego", "salt lake city", "raleigh", "charlotte", "philadelphia",
  "london", "manchester", "cambridge uk", "edinburgh", "bristol", "birmingham",
  "munich", "münchen", "berlin", "hamburg", "frankfurt", "düsseldorf", "cologne", "köln",
  "paris", "amsterdam", "rotterdam", "dublin", "barcelona", "madrid", "lisbon",
  "toronto", "vancouver", "montreal", "ottawa", "calgary", "waterloo",
  "sydney", "melbourne", "brisbane", "auckland", "wellington",
  "tokyo", "seoul", "shanghai", "beijing", "shenzhen",
  "tel aviv", "são paulo", "buenos aires", "mexico city"
];

// ─── TARGET TECH TITLE KEYWORDS (Core + Strong + Stretch Fit) ────────────────
// NOTE: Standalone "engineer" is intentionally NOT included to prevent non-software engineering leakage!
const TECH_TITLE_KEYWORDS = [
  // Tier 1: Core Strongest Fit
  "software", "developer", "software engineer", "software engineering", "software dev",
  "fullstack", "full-stack", "full stack", "sde", "swe", "sse", "mts", "mearn", "mern", "mean stack",
  "backend", "back-end", "node", "typescript", "javascript",
  "forward deployed", "generative ai", "genai", "gen ai", "llm", "ai agent", "agentic",
  "applied ai", "ai engineer", "ai ", "ai/", "ai-", "artificial intelligence",

  // Tier 2: Strong Fit
  "frontend", "front-end", "web dev", "web engineer", "web developer", "react", "next.js", "nextjs",
  "python", "fastapi", "integration engineer", "connector engineer", "solutions engineer", "customer engineer",
  "ai product", "rag", "retrieval", "prompt engineer", "real-time", "realtime", "websocket",

  // Tier 3: Good Fit with Some Stretch
  "cloud engineer", "aws developer", "aws engineer", "serverless", "devops", "platform engineer",
  "microservices", "distributed systems", "security engineer", "application security",
  "graduate engineer trainee", "engineer trainee", "software trainee", "developer intern", "software intern", "coding intern",
  "java", "c++", "cpp", "golang", "go developer", "rust", "application engineer"
];

// ─── UNWANTED FIELD EXCLUSIONS (Sales, Marketing, DevOps, Data Analytics, Non-Tech, Hardware) ────
const UNWANTED_FIELD_EXCLUSIONS = [
  // Sales, Business Development, Telesales, Direct Selling & Marketing
  "sales", "business development", "bde", "bda", "telesales", "inside sales", "field sales",
  "direct sales", "lead generation", "pre-sales", "presales", "sales executive", "sales intern",
  "sales associate", "sales representative", "sales manager", "sales consultant", "sales advisor",
  "account executive", "client acquisition", "relationship manager", "area sales", "channel sales",
  "retail sales", "counter sales", "merchant onboarding", "store manager", "sales trainee",
  "marketing", "digital marketing", "seo", "sem", "social media", "content writer", "copywriter",
  "telecaller", "telecalling", "tele-caller", "telemarketing", "call center", "voice process",
  "non-voice process", "non voice process", "outbound calling", "inbound calling", "customer support",
  "customer service", "customer success", "client support", "chat support", "helpdesk", "desktop support",
  "service desk", "bpo", "kpo", "back office", "data entry", "operations executive", "operations intern",

  // Traditional SysAdmin / IT Support / Network (DevOps/Platform/Cloud IS targeted)
  "sre", "site reliability", "system admin", "sysadmin", "infrastructure engineer",
  "cloud operations", "network engineer", "linux administrator", "system administrator",
  "it admin", "it coordinator", "system support",

  // Weaker Fit Excluded (Mobile, Pure Data Engineering)
  "mobile developer", "android developer", "ios developer", "flutter developer", "react native",
  "swift developer", "kotlin developer", "data engineer", "etl developer", "spark developer",

  // Data Analytics & Business Intelligence (Non-development / BI)
  "data analyst", "business intelligence", "bi analyst", "bi developer", "data analytics",
  "power bi", "tableau developer", "reporting analyst", "business analyst", "data operations",
  "data entry analyst", "excel analyst", "mis executive", "mis analyst",

  // Manual QA & Non-Dev Testing
  "manual tester", "qa tester", "test analyst", "quality assurance analyst",

  // Non-Software Engineering disciplines (Strictly excluded)
  "manufacturing", "mechanical", "civil", "electrical", "electronics", "hardware", "embedded",
  "vlsi", "hvac", "piping", "structural", "chemical", "biomedical", "automobile", "automotive",
  "aeronautical", "aerospace", "cad engineer", "bim engineer", "revit", "site engineer",
  "process engineer", "quality control", "qc engineer", "field engineer", "maintenance engineer",
  "safety engineer", "welding", "metallurgy", "textile", "mining", "petroleum", "draftsman",

  // Non-Tech / Corporate / Healthcare / Finance / HR
  "accounting", "accountant", "auditor", "accounts executive", "hr generalist", "recruiter",
  "human resources", "talent acquisition", "hr executive", "hr intern", "hr recruiter",
  "logistics", "supply chain", "legal counsel", "lawyer", "paralegal", "graphic designer",
  "ui/ux designer", "graphic design", "video editor", "office manager", "receptionist",
  "financial analyst", "operations manager", "nurse", "physician", "pharmacist", "doctor",
  "pharmacovigilance", "clinical research",
  "steuerfachangestellter", "bilanzbuchhalter", "projektkoordinator",
  "vertriebsmitarbeiter", "mediengestalter", "teamleiter", "pflege"
];

// ─── NON-ENGLISH MARKERS ────────────────────────────────────────────────────
const NON_ENGLISH_MARKERS = [
  "(m/w/d)", "(f/m/d)", "all genders", "teilzeit", "vollzeit",
  "personalberatung", "systemhaus", "gesellschaften", "mitarbeiter",
  "(h/f)", "cdi", "alternance"
];

// ─── JUNK / NON-JOB SECTION HEADER EXCLUSIONS ──────────────────────────────
const JUNK_TITLE_EXCLUSIONS = [
  "privacy policy", "terms of use", "terms of service", "terms & conditions",
  "cookie policy", "contact us", "about us", "frequently asked", "faq",
  "login", "sign in", "sign up", "signup", "register", "download app",
  "popular searches", "top categories", "top cities", "browse jobs",
  "job search", "jobs in", "internships in", "for employers", "job seekers",
  "search results", "all rights reserved", "copyright", "why join us",
  "how to apply", "company overview", "explore opportunities", "view all",
  "related jobs", "similar jobs"
];

// ─── JOB SEEKER / FOR-HIRE / FORUM DISCUSSION MARKERS ───────────────────────
const JOB_SEEKER_AND_FORUM_MARKERS = [
  "[for hire]", "[forhire]", "[for-hire]", "[seeking]", "[hire me]", "[available]",
  "[looking for work]", "[looking for job]", "looking for a job", "looking for job",
  "looking for an internship", "looking for internship", "looking for work",
  "seeking an internship", "seeking internship", "seeking entry level", "seeking sde",
  "hire me as", "open to work", "open for work", "need a job", "need an internship",
  "available for hire", "my resume", "resume review", "critique my resume",
  "review my resume", "rant:", "discussion:", "query:", "question:", "how to get a job",
  "how i got", "interview experience:", "should i join", "is it worth", "offer evaluation:",
  "salary discussion", "help needed:", "career advice", "who is hiring?", "who wants to be hired"
];

// ─── SENIORITY EXCLUSIONS (fresher/intern only) ──────────────────────────────
const SENIORITY_EXCLUSIONS = [
  "senior", "sr.", "sr ", "staff", "principal", "lead", "architect",
  "manager", "director", "vp ", "vice president", "head of", "chief",
  "mid-level", "mid level", "intermediate", "experienced",
  "level ii", "level iii", " level 2", " level 3", " l5", " l6", " l7",
  "sde 2", "sde-2", "sde2", "sde 3", "sde-3", "sde3", "sde ii", "sde-ii", "sde iii", "sde-iii",
  "software engineer 2", "software engineer ii", "software engineer 3", "software engineer iii",
  "development engineer 2", "development engineer ii", "development engineer 3", "development engineer iii",
  "engineer ii", "engineer iii", "developer ii", "developer iii",
  "swe 2", "swe-2", "swe2", "swe 3", "swe-3", "swe3",
  "5+ years", "7+ years", "10+ years", "3-5 years", "5-7 years"
];

/**
 * EXPERIENCE CHECK:
 * Explicitly ALLOWS 0 exp / 0-1 / 0-2 / 0-3 yrs / freshers / interns / entry-level / graduates.
 * REJECTS positions that strictly require 2+ or 3+ years of experience (without 0-1/0-2 lower bound).
 */
export function requiresSeniorExperience(text, { allowEntrySignals = true } = {}) {
  if (!text) return false;
  const textLower = text.toLowerCase();

  // 1. Explicitly ALLOW 0 exp, 0-1 yr, 0-2 yrs, 0-3 yrs, 1-2 yrs, freshers, interns, entry-level, graduates, trainees
  if (allowEntrySignals && (
    /\b0\s*(?:-|to|\+)\s*[1-3]\s*(?:years?|yrs?|yoe)\b/i.test(textLower) ||
    /\b1\s*(?:-|to)\s*2\s*(?:years?|yrs?|yoe)\b/i.test(textLower) ||
    /\b(?:0|zero|no)\s*(?:years?|yrs?|yoe|exp|experience)\b/i.test(textLower) ||
    /\b(fresher|freshers|intern|internship|trainee|apprentice|entry-level|entry level|new grad|campus hire|graduate)\b/i.test(textLower)
  )) {
    return false; // Valid for 0 exp / fresher
  }

  // 2. REJECT if text explicitly requires 2+ years, 3+ years, 2-5 years, 3-5 years, or min 2+ years without 0 bound
  const seniorExpRegex = /\b(?:[2-9]|\d{2})\s*\+\s*(?:years?|yrs?|yoe)\b|\b(?:[2-9]|\d{2})\s*(?:-|to)\s*(?:[3-9]|\d{2})\s*(?:years?|yrs?|yoe)\b|\b(?:minimum|at least|requires?|with)\s+(?:[2-9]|\d{2})\+?\s*(?:years?|yrs?|yoe)\b|\b(?:[2-9]|\d{2})\s*(?:years?|yrs?|yoe)\s+(?:of\s+)?experience\b/i;

  const requirements = allowEntrySignals ? textLower : textLower.replace(/\b[01]\s*(?:[-–]|to)\s*[1-3]\s*(?:years?|yrs?|yoe)(?:\s+(?:of\s+)?experience)?\b/g, "");
  return seniorExpRegex.test(requirements);
}

// ─── FRESHER / INTERN BOOST SIGNALS ─────────────────────────────────────────
const FRESHER_BOOST_KEYWORDS = [
  "0-1 year", "0 - 1 year", "0-2 year", "0 - 2 year", "0-3 year", "0 - 3 year",
  "0-1 yrs", "0 - 1 yrs", "0-2 yrs", "0 - 2 yrs", "0-3 yrs", "0 - 3 yrs",
  "0 to 1 year", "0 to 2 years", "0 to 3 years", "0+ years", "0 yrs", "0 yr",
  "no experience required", "no experience", "freshers welcome", "fresher", "freshers",
  "recent graduate", "new grad", "campus hire", "campus recruitment", "internship", "intern",
  "trainee", "apprentice", "graduate trainee", "entry level", "entry-level", "junior", "associate"
];

// ─── FAKE / SCAM / UNPAID EXCLUSION MARKERS ────────────────────────────────
const FAKE_AND_UNPAID_MARKERS = [
  // Explicitly non-salaried or incentive-only listings
  "without stipend", "free internship", "volunteer role", "volunteer position", "without pay",
  "performance based stipend only", "stipend: performance based", "stipend: performance-based",
  "commission only", "100% commission", "incentive only", "incentives only", "incentive based only",
  "pay per lead", "pay per sale", "unpaid internship", "ta/da only", "travel allowance only",
  "expenses only", "reimbursement only",

  // Experience Letter / Certificate only traps
  "certificate only", "certificate of completion only", "certificate + lor only",
  "lor only", "letter of recommendation only", "experience letter only", "experience certificate only",
  "perks only", "lpa: 0",

  // Pay-to-work / Course fees / Registration fees
  "pay to learn", "registration fee", "registration charges", "security deposit",
  "training fee", "training charges", "training and placement", "training cum placement",
  "buy course", "course fee", "course with internship", "course + internship", "pay after placement",
  "income share agreement", "isa of", "interview fee", "interview charges", "placement charges",
  "placement fee", "laptop deposit", "laptop charges", "refundable deposit", "processing fee",
  "documentation fee", "documentation charges", "pay us",

  // Scam / Data Entry / Typing / Copy-Paste fraud / Telecalling
  "data entry", "form filling", "copy paste", "sms sending", "typing job",
  "online typing", "captcha typing", "captcha solving", "survey taker", "earn money online",
  "work from home without investment", "part time typing", "packet packing",
  "handwriting job", "offline data entry", "part-time data entry",
  "telecaller", "telecalling", "tele-caller", "telemarketing", "bpo", "kpo",
  "back office", "voice process", "chat support", "ad posting", "video watching",
  "social media liking", "review rating job",

  // Multi-Level Marketing (MLM) & Pyramid Schemes
  "network marketing", "herbalife", "amway", "forever living", "pyramid scheme",
  "multilevel marketing", "mlm", "direct selling",

  // Contact via Telegram / WhatsApp recruitment scams
  "whatsapp us on", "contact on whatsapp", "send resume on whatsapp",
  "apply via whatsapp", "telegram channel", "t.me/", "msg on telegram",
  "call hr at", "contact hr on whatsapp", "whatsapp your cv", "whatsapp your resume",
  "send cv on whatsapp", "share resume on whatsapp", "wa.me/", "dm on telegram",
  "contact on telegram", "join telegram",

  // Fraudulent / Too-good-to-be-true promises
  "urgent hiring for freshers", "earn up to 50k", "daily payout", "daily earning", "earn daily",
  "earn 1000-2000", "no interview direct joining", "direct joining", "instant hiring without interview",
  "guaranteed job", "job guarantee fee", "100% placement guarantee program", "spot offer letter"
];

// ─── FAKE, SCAM, CERTIFICATE MILL, & MULTI-POSTING SPAM COMPANIES ────────────
const FAKE_AND_SPAM_COMPANIES = [
  // High-frequency LinkedIn programmatic fake employers / scrapers
  "zenithbyte", "um it", "um it solutions", "umit", "crossing infotech", "medinex workforce", "unified mentor", "vortenza systems",
  "devryxa", "appversal", "lexsi labs", "jobgether",

  // Notorious task-based unpaid certificate / fee traps
  "oasis infobyte", "bharat intern", "octanet", "shadowfox", "technohacks",
  "codealpha", "codsoft", "cognifyz", "sync interns", "nullclass", "innobyte",
  "teachnook", "cipherschools", "vaultofcodes", "the sparks foundation", "letsgrowmore",
  "lgmvip", "suven consultants", "verzeo", "techvolt", "brainwave matrix",
  "skilldzire", "codeclause", "internpe", "nexus info", "motioncut", "apexplanet",
  "edufabric", "growintern", "prodigy infotech", "learnx", "codequotient",

  // Generic fake / placeholder / dubious consultancy names
  "hiring team", "hr department", "job provider", "unknown", "test company",
  "lorem ipsum", "shine employer", "timesjobs employer", "foundit employer",
  "wellfound startup", "dev.to post", "placement services", "consultancy services",
  "placement cell", "hr consultancy", "seven consultancy", "skywings advisors"
];

// ─── DELHI-NCR REGION MARKERS (high priority on-site/hybrid location) ────────
export const DELHI_NCR_MARKERS = [
  "noida", "gurgaon", "gurugram", "delhi", "new delhi",
  "greater noida", "ghaziabad", "faridabad", "delhi ncr", "delhi-ncr", "ncr",
  "manesar", "sonipat", "bahadurgarh"
];

function locationWords(words) {
  return new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?=$|[^\\p{L}\\p{N}])`, "iu");
}

const INDIA_LOCATION = locationWords(INDIA_LOCATION_MARKERS);
const NCR_LOCATION = locationWords(DELHI_NCR_MARKERS);
const FOREIGN_LOCATION = locationWords([...FOREIGN_COUNTRIES_AND_CITIES, "us", "eu"]);
const FOREIGN_RESTRICTION = locationWords(FOREIGN_ONLY_RESTRICTIONS);
const US_STATE = /,\s*(?:ca|ny|tx|wa|ma|il|fl|nc|ga|co|pa|va|oh|nj|mi|az|or|ut|md|dc|mo|mn|in|tn|wi|ct)\b/i;
const INDIA_EXCLUSION = /\b(?:except|excluding|excludes?|outside)\s+(?:of\s+)?india\b|\bindia\s+(?:is\s+)?excluded\b|\bnot\s+(?:open|available|eligible)\s+(?:to|in|for)\s+(?:applicants\s+(?:in|from)\s+)?india\b/i;
const INDIA_REMOTE = /\b(?:remote(?:ly)?|work from home)\s+(?:from|within|in)\s+india\b|\b(?:candidates?|applicants?)\s+(?:(?:must|may|can)\s+be\s+)?(?:based|located)\s+in\s+india\b/i;
const RESTRICTED_LOCATION = /\b(?:remote only in|only available in|only open to (?:applicants|candidates) (?:in|from)|must (?:reside|live) in)\s+([^\n.;]+)/gi;
const WORLDWIDE_LOCATION = /^(?:anywhere(?: in the world)?|worldwide|all countries|global|remote\s*[-–—,(:/]?\s*(?:worldwide|globally|global|anywhere(?: in the world)?|all countries)\)?|(?:worldwide|global)\s*[-–—,(:/]?\s*remote\)?)$/i;
const WORLDWIDE_DESCRIPTION = /\bwork(?: remotely)?\s+from anywhere in the world\b|\b(?:role|position|job)\s+is\s+(?:fully\s+)?remote\s+(?:worldwide|globally|from anywhere in the world)\b|\bremote\s+(?:role|position|job)\s+(?:open|available)\s+to\s+(?:candidates|applicants)\s+worldwide\b/i;

export function getReportedLocation(job) {
  const location = String(job.location || "").trim();
  const source = String(job.source || "");
  if (!Object.hasOwn(job, "postedAt")) {
    // Older adapters used search locations and a fabricated worldwide fallback.
    if (/^(?:Freshersworld|Wellfound|Foundit|Shine|TimesJobs|Naukri|Indeed India)\b/i.test(source)) return "";
    if (/^(?:Remotive|Himalayas|Jobicy|RemoteOK)$/i.test(source) && /^Remote \(Worldwide\)$/i.test(location)) return "";
    if (/^InternDoor$/i.test(source)) return location.replace(/\s*\(India\)$/i, "");
  }
  return /^(?:remote\s*\/\s*)?unspecified$/i.test(location) ? "" : location;
}

function getLocationLabels(description = "") {
  return [...(description || "").matchAll(/(?:^\s*(?:job\s+|work\s+|office\s+)?location\s*:\s*|\b(?:role|position|job|candidates?|applicants?)\s+(?:is|are|must be|may be|can be)\s+(?:based|located)\s+in\s+)([^\n.;]+)/gim)]
    .map(match => match[1].trim()).join("; ");
}

function isIndiaCountry(country) {
  return /^(?:IN|IND|India)$/i.test(String(country).trim());
}

export function isRemoteJob(job) {
  const workplace = String(job.workplaceType || "");
  const location = `${getReportedLocation(job)} ${getLocationLabels(job.description)}`;
  if (/\b(?:hybrid|on[- ]?site|in[- ]office)\b/i.test(`${workplace} ${location}`)) return false;
  return /\b(?:remote|work from home|wfh)\b/i.test(`${workplace} ${location}`) ||
    WORLDWIDE_DESCRIPTION.test(job.description || "") ||
    /\b(?:role|position|job)\s+is\s+(?:fully\s+)?remote\b|\bwork remotely from\b/i.test(job.description || "");
}

export function getIndiaEligibility(job) {
  const location = getReportedLocation(job);
  const labels = getLocationLabels(job.description);
  const description = job.description || "";
  const context = `${job.title || ""} ${location} ${description}`;
  const restrictedPlaces = [...description.matchAll(RESTRICTED_LOCATION)].map(match => match[1]);
  if (INDIA_EXCLUSION.test(context) || FOREIGN_RESTRICTION.test(context.replace(/[-–—]/g, " ")) ||
    restrictedPlaces.some(place => FOREIGN_LOCATION.test(place) && !INDIA_LOCATION.test(place))) return "foreign-restricted";
  if (labels && !INDIA_LOCATION.test(labels) && (FOREIGN_LOCATION.test(labels) || US_STATE.test(labels))) return "foreign-restricted";
  if (Array.isArray(job.timezoneRestrictions) && job.timezoneRestrictions.length &&
    !job.timezoneRestrictions.some(offset => Number(offset) === 5.5)) return "foreign-restricted";

  const countries = Array.isArray(job.eligibleCountries) ? job.eligibleCountries.filter(Boolean) : [];
  if (countries.length) return countries.some(isIndiaCountry) ? "india-explicit" : "foreign-restricted";
  if (job.locationCountry) return isIndiaCountry(job.locationCountry) ? "india-explicit" : "foreign-restricted";

  const places = [location, labels].filter(Boolean);
  const hasIndia = places.some(place => INDIA_LOCATION.test(place) && !US_STATE.test(place.replace(/,\s*IN\s*$/i, "")) &&
    (!FOREIGN_LOCATION.test(place) || /\bindia\b/i.test(place)));
  if (hasIndia) return "india-explicit";
  if (places.some(place => FOREIGN_LOCATION.test(place) || US_STATE.test(place))) return "foreign-restricted";
  if (INDIA_REMOTE.test(description)) return "india-explicit";

  if (isRemoteJob(job) && (places.some(place => WORLDWIDE_LOCATION.test(place)) || WORLDWIDE_DESCRIPTION.test(description))) {
    return "global-remote";
  }
  return "ambiguous";
}

export function isLocationEligible(job) {
  const eligibility = getIndiaEligibility(job);
  return eligibility === "india-explicit" || eligibility === "global-remote";
}

export function isDelhiNCRLocation(job) {
  return getIndiaEligibility(job) === "india-explicit" && NCR_LOCATION.test(`${getReportedLocation(job)} ${getLocationLabels(job.description)}`);
}

export function getEligibilityLabel(job) {
  const eligibility = getIndiaEligibility(job);
  if (eligibility === "global-remote") return "🌐 Worldwide remote";
  if (eligibility === "foreign-restricted") return "❌ Outside India eligibility";
  if (eligibility !== "india-explicit") return "⚠️ India eligibility unknown";
  if (isDelhiNCRLocation(job)) return "📍 Delhi-NCR";
  return isRemoteJob(job) ? "🇮🇳 Remote in India" : "🇮🇳 India";
}

export function isRemotePaidJob(job) {
  return isRemoteJob(job) && getCompensation(job).status === "paid";
}

/**
 * Detect fake, scam, unpaid, pay-to-work, forum discussion, or fraudulent job listings
 */
export function isFakeJob(job) {
  const titleLower = (job.title || "").toLowerCase();
  const descLower = (job.description || "").toLowerCase();
  const companyLower = (job.company || "").toLowerCase();
  const textLower = `${titleLower} ${descLower} ${companyLower}`;

  if (getCompensation(job).status === "unpaid") {
    return true;
  }

  // 1. Check for fake / scam / unpaid keywords
  if (FAKE_AND_UNPAID_MARKERS.some(marker => textLower.includes(marker))) {
    return true;
  }

  // 2. Check for job seeker / forum discussion posts
  if (JOB_SEEKER_AND_FORUM_MARKERS.some(marker => titleLower.includes(marker) || descLower.substring(0, 120).includes(marker))) {
    return true;
  }

  // 3. Known fake / scam / spam companies or aggregators
  if (FAKE_AND_SPAM_COMPANIES.some(fc => companyLower.includes(fc) || textLower.includes(fc))) {
    return true;
  }

  // 4. Programmatic multi-pipe keyword stuffing template (e.g. "Role | Entry Level | Fresher | Skills... | Remote")
  if (/\|\s*(?:entry level|fresher)\s*\|/i.test(job.title) || /\|\s*fresher\s*\|\s*remote/i.test(job.title)) {
    return true;
  }

  // 5. Repeated junk phrases or missing real title
  if (/lorem ipsum|sample text|test title/i.test(textLower)) {
    return true;
  }

  return false;
}

/**
 * Check if a job title is tech-relevant (Fullstack/AI/Software) and fresher/intern level
 */
export function matchesKeywords(job) {
  const titleLower = (job.title || "").toLowerCase();
  const textLower = `${job.title} ${job.description}`.toLowerCase();

  // 0a. STRICTLY REJECT any GitHub sources, GitHub links, or GitHub repo jobs
  const sourceLower = (job.source || "").toLowerCase();
  const linkLower = (job.link || "").toLowerCase();
  if (sourceLower.includes("github") || /(?:^|\.)github\.com$/i.test(URL.parse(linkLower)?.hostname || "")) {
    return false;
  }

  // 0b. Exclude non-job section headers scraped from website footers/navbars
  if (JUNK_TITLE_EXCLUSIONS.some(junk => titleLower.includes(junk))) {
    return false;
  }

  // 0c. Exclude blog post articles, listicles, or roundups
  const listicleRegex = /\b\d+\s+(?:[a-z0-9\-]+\s+){0,3}(?:jobs|internships|roles|opportunities|companies|sites|places|openings)\b|\btop\s+\d+\b|\bhow to (?:get|find|land|apply|ace|pass|prepare)\b|\bguide to\b|\bbest (?:websites|platforms|places|repos|repositories|tools) (?:to|for)\b|\b(?:job|jobs|hiring|internship|internships)\s+(?:roundup|round-up|round up|list|bulletin)\b|\blist of (?:remote|tech|software|internship|fresher)\b|\byou can apply to\b|\bthese companies want\b|\bcompanies (?:want|hiring|that hire)\b|\bactive opportunities\b/i;
  if (listicleRegex.test(titleLower)) {
    return false;
  }

  // 0d. Exclude Job Seekers / [FOR HIRE] / Forum Discussions
  if (JOB_SEEKER_AND_FORUM_MARKERS.some(marker => titleLower.includes(marker) || (job.description || "").substring(0, 100).toLowerCase().includes(marker))) {
    return false;
  }

  // 1. Exclude Senior / Mid-Level roles
  if (SENIORITY_EXCLUSIONS.some(e => titleLower.includes(e))) {
    return false;
  }

  // 2. Exclude postings requiring 2+ years of experience
  if (requiresSeniorExperience(textLower)) {
    return false;
  }

  // 3. Exclude Unwanted Fields (Sales, Marketing, DevOps, Data Analytics, SysAdmin, Support, QA, Non-Software Engineering)
  const companyLower = (job.company || "").toLowerCase();
  if (UNWANTED_FIELD_EXCLUSIONS.some(e => titleLower.includes(e) || companyLower.includes(e))) {
    return false;
  }

  // Also check if description begins or is predominantly sales/telecalling/non-tech
  const descLower = (job.description || "").toLowerCase();
  const salesDescIndicators = [
    "cold calling", "lead generation", "sales target", "sales targets",
    "outbound calls", "inbound calls", "telecalling", "telesales", "bpo process",
    "field sales", "door to door", "selling products", "selling services",
    "electrical drawings", "substations and infrastructure", "revit, autocad"
  ];
  if (salesDescIndicators.some(s => descLower.includes(s))) {
    return false;
  }

  // 4. Exclude Non-English listings
  if (NON_ENGLISH_MARKERS.some(m => titleLower.includes(m))) {
    return false;
  }

  // 5. Require at least one target tech keyword in title (Full-Stack, Software, Web, AI/ML, SDE, etc.)
  const isTechTitle = TECH_TITLE_KEYWORDS.some(k => titleLower.includes(k));
  if (!isTechTitle) {
    return false;
  }

  return true;
}

/**
 * Ghost listing detection (stale/vague posts)
 */
export function isGhostListing(job) {
  if (!job.title || job.title.trim().length < 3) {
    return true;
  }
  if (!job.description || job.description.trim().length < 15) {
    return true; // Require basic description
  }

  const posting = getPostingTime(job);
  const maxAgeDays = parseInt(process.env.MAX_JOB_AGE_DAYS || "14", 10);
  if (posting && Date.now() - posting.timestamp > maxAgeDays * 86_400_000) return true;

  return false;
}

/**
 * Validate that the job has a real, specific application URL (not generic search, category landing, homepage, or placeholder)
 */
export function isValidJobUrl(job) {
  if (!job.link || typeof job.link !== "string") return false;
  const link = job.link.trim();
  if (!/^https?:\/\//i.test(link)) return false;

  // Reject placeholder & test links
  if (/example\.com|localhost|127\.0\.0\.1|placeholder/i.test(link)) return false;

  // Reject generic search/category landing pages with no specific individual job post
  const genericSearchPatterns = [
    /^https?:\/\/(?:www\.)?wellfound\.com\/jobs\/?(?:\?.*)?$/i,
    /^https?:\/\/(?:www\.)?wellfound\.com\/(?:role|location)\/.*$/i,
    /^https?:\/\/(?:www\.)?freshersworld\.com\/jobs\/category(?:\/.*)?$/i,
    /^https?:\/\/(?:www\.)?foundit\.in\/srp\/.*$/i,
    /^https?:\/\/(?:www\.)?shine\.com\/job-search\/.*$/i,
    /^https?:\/\/(?:www\.)?timesjobs\.com\/candidate\/.*$/i,
    /^https?:\/\/(?:www\.)?google\.com\/about\/careers\/applications\/jobs\/results.*$/i,
    /^https?:\/\/(?:www\.)?linkedin\.com\/jobs\/search.*$/i,
    /^https?:\/\/(?:www\.)?naukri\.com\/.*-(?:jobs|careers)(?:\?.*)?$/i,
    /^https?:\/\/dev\.to\/listings\/cfp\/?.*$/i,
  ];

  if (genericSearchPatterns.some(regex => regex.test(link))) {
    return false;
  }

  // Reject bare root URLs (e.g. "https://wellfound.com", "https://shine.com/")
  try {
    const parsed = new URL(link);
    if (parsed.pathname === "/" || parsed.pathname === "") {
      return false;
    }
  } catch {
    return false;
  }

  return true;
}

/**
 * Master eligibility filter. Delivery limits are applied after jobs enter the backlog.
 */
export function filterJobs(jobs) {
  const stats = { total: 0, ghosted: 0, fakeJobs: 0, invalidUrls: 0, notTech: 0, locationFail: 0, passed: 0 };

  const result = jobs.filter(job => {
    stats.total++;

    if (isGhostListing(job)) {
      stats.ghosted++;
      return false;
    }
    if (!isValidJobUrl(job)) {
      stats.invalidUrls++;
      return false;
    }
    if (isFakeJob(job)) {
      stats.fakeJobs++;
      return false;
    }
    if (!matchesKeywords(job)) {
      stats.notTech++;
      return false;
    }
    if (!isLocationEligible(job)) {
      stats.locationFail++;
      return false;
    }

    stats.passed++;
    return true;
  });

  console.log(`[Filter Stats] Total: ${stats.total} | Ghost: ${stats.ghosted} | Invalid URLs: ${stats.invalidUrls} | 🚫 Fake/Unpaid/Seeker: ${stats.fakeJobs} | Not-Target-Tech/Senior/Non-Software: ${stats.notTech} | Location-Fail: ${stats.locationFail} | ✅ Passed: ${stats.passed}`);
  return result;
}
