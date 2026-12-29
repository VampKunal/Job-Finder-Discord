/**
 * Multi-Candidate Groq LLM Relevance & India-Eligibility Scoring Module v3
 * 
 * Key changes:
 * - Strict exclusion of DevOps, Data Analytics, Telecalling, BPO, & non-matching roles
 * - Deep skill & candidate project matching for Kunal Rai & Akshat Jain
 * - Delhi NCR (Noida/Gurgaon/Delhi) roles get top location priority boost (+2 points)
 * - Remote Paid roles get top remote priority boost (+1.5 points)
 * - Fake / Unpaid / Scam jobs get hard penalty (score 0-2)
 */

import Groq from "groq-sdk";
import { GoogleGenerativeAI } from "@google/generative-ai";
import fs from "fs";
import path from "path";
import { getEligibilityLabel, getIndiaEligibility, isDelhiNCRLocation, isLocationEligible, isRemoteJob, isRemotePaidJob, isFakeJob, requiresSeniorExperience } from "./filter.js";
import { getCompensation } from "./job_facts.js";
import { scrapeJobPageText } from "./page_scraper.js";

let groq = null;
if (process.env.GROQ_API_KEY) {
  groq = new Groq({ apiKey: process.env.GROQ_API_KEY, maxRetries: 0 });
}

let gemini = null;
if (process.env.GEMINI_API_KEY) {
  gemini = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
}

// Active Groq models in order of priority (Fastest & most reliable first)
const GROQ_MODELS = [
  "openai/gpt-oss-20b",
  "openai/gpt-oss-120b",
  "qwen/qwen3.8-27b"
];
const groqCooldowns = new Map();

function groqRetryAt(error, now) {
  const header = error.headers?.["retry-after"]?.trim();
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return now + Math.max(1, seconds) * 1000;
    const retryAt = Date.parse(header);
    if (retryAt > now) return retryAt;
  }
  return now + 60_000;
}

// Unwanted field & weaker-fit titles to penalize in heuristic scoring
const UNWANTED_ROLE_PATTERNS = /sales|business development|\bbde\b|\bbda\b|telesales|marketing|seo|content writer|copywriter|sysadmin|system admin|data analyst|data analytics|business analyst|bi analyst|power bi|tableau|it support|helpdesk|telecaller|telecalling|bpo|kpo|manual tester|qa tester|customer service|customer support|recruiter|talent acquisition|mobile developer|android developer|ios developer|flutter|react native|data engineer/i;
const DEFAULT_PROFILE = { name: "Kunal Rai", role: "Software Engineer", skills: ["javascript", "python"] };
const ENTRY_TITLE = /\b(?:intern(?:ship)?|fresher|graduate|junior|entry[- ]level|trainee|apprentice|sde[- ]?1)\b/i;
const ENTRY_REQUIREMENT = /\b(?:freshers welcome|no experience required|0\s*[-–]\s*[1-3]\s*(?:years?|yrs?))\b/i;

function containsTerm(text, term) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, "i").test(text);
}

/**
 * Load all candidate profiles from the profiles/ directory
 */
export function loadProfiles() {
  const profilesDir = path.resolve(process.cwd(), "profiles");
  const profiles = [];

  if (fs.existsSync(profilesDir)) {
    const files = fs.readdirSync(profilesDir);
    for (const file of files) {
      if (file.endsWith(".json")) {
        try {
          const content = fs.readFileSync(path.join(profilesDir, file), "utf-8");
          const parsed = JSON.parse(content);
          if (parsed.name) profiles.push(parsed);
        } catch (err) {
          console.warn(`[Score] Failed reading profile file ${file}: ${err.message}`);
        }
      }
    }
  }

  // Fallback to legacy profile.json if profiles directory has no valid profiles
  if (profiles.length === 0) {
    const legacyPath = path.resolve(process.cwd(), "profile.json");
    if (fs.existsSync(legacyPath)) {
      try {
        const legacyProfile = JSON.parse(fs.readFileSync(legacyPath, "utf-8"));
        profiles.push({ name: "Kunal Rai", ...legacyProfile });
      } catch (e) {}
    }
  }

  return profiles;
}

function sanitizeBestMatch(bestMatchRaw, profiles) {
  if (!bestMatchRaw) return "Both";
  const lower = bestMatchRaw.toLowerCase();
  if (lower.includes("both")) return "Both";
  if (lower.includes("neither") || lower.includes("none")) return "Neither";

  for (const p of profiles) {
    const firstName = p.name.split(" ")[0].toLowerCase();
    if (lower.includes(firstName) || lower.includes(p.name.toLowerCase())) {
      return p.name;
    }
  }
  return "Both";
}

/**
 * Robust JSON extraction and parser for LLM responses
 */
function parseAIJsonResponse(raw) {
  if (!raw || typeof raw !== "string") return null;
  try {
    // 1. Strip reasoning thoughts e.g. <think>...</think>
    let clean = raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    // 2. Strip markdown code fences e.g. ```json ... ```
    clean = clean.replace(/```json/gi, "").replace(/```/g, "").trim();
    // 3. Extract JSON object substring
    const firstBrace = clean.indexOf("{");
    const lastBrace = clean.lastIndexOf("}");
    if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
      return null;
    }
    const jsonSubstring = clean.substring(firstBrace, lastBrace + 1);
    // 4. Try standard JSON.parse
    try {
      return JSON.parse(jsonSubstring);
    } catch {
      // Clean potential trailing commas before closing braces/brackets
      const fixedJson = jsonSubstring
        .replace(/,\s*([\}\]])/g, "$1")
        .replace(/[\u0000-\u001F]+/g, " ");
      return JSON.parse(fixedJson);
    }
  } catch {
    return null;
  }
}

/**
 * Smart local heuristic scoring with India-first, Delhi-NCR, Skills & Project alignment
 */
export function evaluateHeuristicScoring(job, profiles) {
  if (isFakeJob(job)) {
    return {
      bestMatch: "Neither",
      favoredReason: "Rejected: Suspected fake, scam, or unpaid position.",
      maxScore: 0,
      candidates: profiles.map(p => ({
        name: p.name,
        score: 0,
        remoteEligible: "❌ Fake/Unpaid",
        reason: "Position flagged as unpaid or non-legitimate job."
      }))
    };
  }

  const titleLower = (job.title || "").toLowerCase();
  const text = `${job.title} ${job.company} ${job.location} ${job.description}`.toLowerCase();

  // Instant penalty if job is DevOps, Data Analytics, Support, BPO, etc.
  if (UNWANTED_ROLE_PATTERNS.test(titleLower)) {
    return {
      bestMatch: "Neither",
      favoredReason: "Rejected: Role is DevOps / Data Analytics / Support, not matching target Full-Stack or AI/ML fields.",
      maxScore: 1,
      candidates: profiles.map(p => ({
        name: p.name,
        score: 1,
        remoteEligible: "❌ Unwanted Field",
        reason: "Role does not match candidate Full-Stack/AI engineering focus."
      }))
    };
  }

  const eligibility = getIndiaEligibility(job);
  const isDelhiNCR = isDelhiNCRLocation(job);
  const isRemotePaid = isLocationEligible(job) && isRemotePaidJob(job);

  // Experience requirement check: If job strictly requires 2+ years of exp (without 0 exp / 0-2 yrs bound), hard cap score at 2
  const hasExpReq = requiresSeniorExperience(text);

  let locationCeiling = { "india-explicit": 10, "global-remote": 9, ambiguous: 5, "foreign-restricted": 2 }[eligibility];
  const remoteLabel = getEligibilityLabel(job);

  if (hasExpReq) {
    locationCeiling = Math.min(locationCeiling, 2);
  }

  const candidateScores = profiles.map(p => {
    let score = 4; // Base score
    let matchedSkills = [];
    let matchedProjects = [];

    const pSkills = (p.skills || []).map(s => s.toLowerCase());
    const pRole = (p.role || "").toLowerCase();
    const pProjects = Array.isArray(p.projects) ? p.projects : [];

    // ── Skill matching ──────────────────────────────────────────────────
    pSkills.forEach(skill => {
      if (text.includes(skill.toLowerCase())) {
        score += 0.5;
        if (matchedSkills.length < 5) matchedSkills.push(skill);
      }
    });

    // ── Project stack matching ──────────────────────────────────────────
    if (pProjects.length > 0) {
      const projText = pProjects.join(" ").toLowerCase();
      const keyTechs = ["next.js", "react", "node.js", "express", "fastapi", "rag", "langchain", "langgraph", "qdrant", "redis", "socket.io", "gemini", "pytorch", "tensorflow", "opencv", "vector"];
      keyTechs.forEach(tech => {
        if (projText.includes(tech) && text.includes(tech)) {
          score += 0.5;
          if (matchedProjects.length < 3) matchedProjects.push(tech);
        }
      });
    }

    // ── Role alignment (Tier 1 Core -> Tier 2 Strong -> Tier 3 Stretch) ────
    if (/full[\s-]*stack|sde|software development engineer|software engineer|backend.*(node|typescript|ts)|forward deployed|generative ai|genai|llm|ai agent|agentic|applied ai/i.test(titleLower)) {
      score += 2.5;
    } else if (/frontend|react|next\.js|python.*backend|fastapi|integration engineer|connector engineer|solutions engineer|customer engineer|ai product|rag|retrieval|real-time|websocket/i.test(titleLower)) {
      score += 1.5;
    } else if (/cloud engineer|aws|serverless|devops|platform engineer|microservices|distributed systems|security.*backend|graduate engineer trainee|trainee/i.test(titleLower)) {
      score += 0.5;
    } else if (pRole.includes("full-stack") || pRole.includes("full stack")) {
      if (/web|node|software|developer/i.test(titleLower)) {
        score += 1.5;
      }
    }
    if (pRole.includes("ai") || pRole.includes("ml") || pRole.includes("generative")) {
      if (/ai|rag|llm|gen\s?ai|agent/i.test(titleLower)) {
        score += 1.5;
      }
    }

    // ── Fresher/Intern boost ────────────────────────────────────────────
    if (/intern|internship|fresher|graduate|junior|entry-level|trainee|apprentice/i.test(titleLower)) {
      score += 1.5;
    }

    // ── PRIORITY BOOST 1: Delhi-NCR Location ─────────────────────────────
    if (isDelhiNCR) {
      score += 2.0;
    }

    // ── PRIORITY BOOST 2: Remote Paid Job ─────────────────────────────────
    if (isRemotePaid) {
      score += 1.5;
    }

    if (eligibility === "india-explicit") {
      score += 0.5;
    }

    if (hasExpReq) {
      score = 2;
    }

    score = Math.min(Math.max(Math.round(score), 1), locationCeiling);

    const matchedStr = matchedSkills.length > 0 ? matchedSkills.slice(0, 4).join(", ") : "tech requirements";
    const projNote = matchedProjects.length > 0 ? ` (Project match: ${matchedProjects.join(", ")})` : "";
    return {
      name: p.name,
      score,
      remoteEligible: remoteLabel,
      reason: `Matched: ${matchedStr}${projNote}.`
    };
  });

  const scoresByName = Object.fromEntries(candidateScores.map(c => [c.name, c.score]));
  const kunalProfile = profiles.find(c => c.name.toLowerCase().includes("kunal"));
  const akshatProfile = profiles.find(c => c.name.toLowerCase().includes("akshat"));

  const kunalScore = kunalProfile ? (scoresByName[kunalProfile.name] || 0) : 0;
  const akshatScore = akshatProfile ? (scoresByName[akshatProfile.name] || 0) : 0;

  let bestMatch = "Neither";
  let favoredReason = "Job did not closely match candidate skill profiles.";
  const maxScore = Math.max(...candidateScores.map(c => c.score), 0);

  if (maxScore >= 6) {
    if (Math.abs(kunalScore - akshatScore) <= 1) {
      bestMatch = "Both";
      favoredReason = "Role aligns equally well with both Kunal (Full-Stack) and Akshat (AI/ML).";
    } else if (kunalScore > akshatScore && kunalProfile) {
      bestMatch = kunalProfile.name;
      favoredReason = "Job favors web / full-stack engineering & React/Node stack (Kunal).";
    } else if (akshatProfile) {
      bestMatch = akshatProfile.name;
      favoredReason = "Job favors AI/ML model development & Python/GenAI stack (Akshat).";
    }
  }

  const priorityLabel = isDelhiNCR ? "📍 Delhi-NCR" : isRemotePaid ? "🏠💰 Remote Paid" : "Standard";

  return {
    bestMatch,
    favoredReason: `${favoredReason} [${priorityLabel}]`,
    maxScore,
    candidates: candidateScores
  };
}

function needsJobDetails(description) {
  return description.length < 250 || description.includes("Found via LinkedIn Public Jobs Search");
}

export function scoreClearMatch(job, profiles, minScore) {
  const description = job.description || "";
  if (needsJobDetails(description)) return null;
  if (!ENTRY_TITLE.test(job.title) && !ENTRY_REQUIREMENT.test(description)) return null;
  if (getIndiaEligibility(job) !== "india-explicit") return null;

  const text = `${job.title} ${description}`;
  if (requiresSeniorExperience(text, { allowEntrySignals: false })) return null;
  if (isRemoteJob(job) && getCompensation(job).status !== "paid") return null;

  const candidates = profiles.length ? profiles : [DEFAULT_PROFILE];
  if (candidates.some(profile => typeof profile.name !== "string" || !Array.isArray(profile.skills) ||
    profile.skills.some(skill => typeof skill !== "string") ||
    (profile.role && typeof profile.role !== "string"))) return null;
  const score = evaluateHeuristicScoring(job, candidates);
  const matches = candidates.filter((profile, index) => {
    if (score.candidates[index].score < Math.max(8, minScore)) return false;
    const skills = new Set(profile.skills.map(skill => skill.trim().toLowerCase()));
    return [...skills].filter(skill => skill.length >= 2 && containsTerm(text, skill)).length >= 2;
  });
  if (!matches.length) return null;
  return {
    ...score,
    bestMatch: matches.map(profile => profile.name).join(", "),
    favoredReason: "The listing includes an entry-level role, an India location, and matching skills."
  };
}

export async function scoreJobForCandidates(job, profiles = loadProfiles()) {

  if (profiles.length === 0) {
    return evaluateHeuristicScoring(job, [DEFAULT_PROFILE]);
  }

  // 1. Only scrape full job page content if existing description is short or generic
  let fullContent = job.description || "";
  const pageUrl = job.link || job.url;
  const needsPageScrape = needsJobDetails(fullContent);
  if (pageUrl && needsPageScrape) {
    const scrapedText = await scrapeJobPageText(pageUrl, false);
    if (scrapedText && scrapedText.length > fullContent.length) {
      fullContent = scrapedText;
    }
  }

  const enrichedJob = { ...job, description: fullContent };
  if (!isLocationEligible(enrichedJob) || isFakeJob(enrichedJob)) {
    return { rejected: true, maxScore: 0 };
  }

  if (!groq) {
    return evaluateHeuristicScoring(enrichedJob, profiles);
  }

  const isDelhiNCR = isDelhiNCRLocation(job);
  const isRemotePaid = isRemotePaidJob(job);

  const prompt = `
You are an expert technical recruiter evaluating a job posting for 0-EXPERIENCE / FRESHER candidates located in DELHI NCR, INDIA.
Candidates:
${profiles.map((p, idx) => `[Candidate ${idx + 1}] Name: "${p.name}", Role: "${p.role}", Skills: ${p.skills.join(", ")}, Projects: ${Array.isArray(p.projects) ? p.projects.join(" | ") : ""}`).join("\n")}

STRICT TARGET FIELDS & 0-EXPERIENCE EVALUATION RULES:
1. Candidate names MUST strictly match exact profile names ("${profiles.map(p => p.name).join('", "')}").
2. 0-EXPERIENCE / FRESHER FOCUS: High priority for jobs accepting freshers (0 exp, 0-1 yrs, 0-2 yrs, 0-3 yrs, interns, trainees, graduates, entry-level, SDE-1).
3. SENIORITY REJECTION: REJECT & SCORE 1-2 MAX if the job strictly requires 2+ or 3+ years of experience without entry options for freshers.
4. ROLE FIT TIERS (SCORE ACCORDINGLY):
   - CORE STRONGEST FIT (8-10): Full-Stack Developer (Intern/Fresher), SDE Intern/SDE-1, Backend Developer (Node.js/TypeScript), Forward Deployed Engineer, Generative AI / LLM Engineer, AI Agent / Agentic AI Engineer (LangGraph, CRAG, multi-agent), Applied AI Engineer.
   - STRONG FIT (7-9): Frontend Developer (React/Next.js), Python Backend Developer (FastAPI), Integration/Connector Engineer (OAuth/SaaS), Solutions/Customer Engineer (technical demos), AI Product Engineer, RAG/Search & Retrieval Engineer, Real-Time Systems Engineer (Socket.IO/WebSockets).
   - GOOD STRETCH FIT (6-7): Cloud Engineer / AWS Developer (Lambda, S3, IAM), Serverless Developer, DevOps / Platform Engineer (Terraform, Docker, CI/CD), Microservices / Distributed Systems Engineer (RabbitMQ, Redis), Security-minded Backend Engineer, Software Engineer Trainee / GET.
   - WEAKER FIT / REJECT (1-3 MAX): Mobile Developer (Android/iOS/Flutter/React Native), pure Data Engineer (Spark/Airflow), traditional ML model-training-only roles without LLM/GenAI.
   - EXCLUDE (1-2 MAX): Sales, BDE/BDA, Marketing, SEO, Content, Telecalling, BPO, Helpdesk, SysAdmin, Data Analytics/BI, Manual QA, or non-software roles.
5. LOCATION BOOST: Candidates are in Delhi-NCR. Give a STRONG SCORE BOOST (+2) for jobs in NOIDA, DELHI, NEW DELHI, GURGAON/GURUGRAM, GREATER NOIDA, GHAZIABAD, FARIDABAD, or DELHI-NCR! (Delhi NCR Job = ${isDelhiNCR ? "YES" : "NO"})
6. REMOTE BOOST: Give a STRONG SCORE BOOST (+1.5) for REMOTE PAID jobs! (Remote Paid Job = ${isRemotePaid ? "YES" : "NO"})
7. FRAUD / UNPAID REJECT: REJECT / SCORE 0-2 MAX if the job is UNPAID, Zero Stipend, Scam, Pay-to-work, Data Entry, Experience-Letter-Only, or fake.
8. Use the location eligibility and compensation provided below. Keep compensation unknown when it is undisclosed. Focus the fit reasons on experience and skills.

Job Details:
- Title: ${job.title}
- Company: ${job.company}
- Location: ${job.location}
- Eligibility: ${getEligibilityLabel(job)}
- Compensation: ${getCompensation(job).label}
- Source: ${job.source}
- Priority Markers: ${isDelhiNCR ? "📍 Delhi-NCR (Noida/Gurgaon/Delhi)" : ""} ${isRemotePaid ? "🏠💰 Remote Paid" : ""}
- Full Scraped Job Content: ${fullContent.slice(0, 1200)}

Respond ONLY with valid JSON:
{
  "bestMatch": "Exact candidate name (e.g. 'Kunal Rai' or 'Akshat Jain') or 'Both' or 'Neither'",
  "favoredReason": "One short sentence explaining why this job fits 0-exp / fresher candidates.",
  "candidates": [
    {
      "name": "Exact candidate name from prompt",
      "score": 8,
      "reason": "One concise sentence specifying candidate skill/project match and fresher eligibility."
    }
  ]
}
`;

  // Try active Groq models in order
  for (const modelId of GROQ_MODELS) {
    if (groqCooldowns.get(modelId) > Date.now()) continue;
    try {
      const res = await groq.chat.completions.create(
        {
          model: modelId,
          messages: [{ role: "user", content: prompt }],
          max_tokens: 450,
          temperature: 0.1,
        },
        { signal: AbortSignal.timeout(6000) }
      );

      const raw = res.choices[0]?.message?.content?.trim() || "";
      const parsed = parseAIJsonResponse(raw);
      if (!parsed) continue;

      const rawCandidates = Array.isArray(parsed.candidates) ? parsed.candidates : [];
      const sanitizedCandidates = profiles.map((p, idx) => {
        const rawC = rawCandidates[idx] || rawCandidates.find(c => (c.name || "").toLowerCase().includes(p.name.split(" ")[0].toLowerCase())) || {};
        let score = typeof rawC.score === "number" ? rawC.score : 4;

        if (isDelhiNCR && score >= 5 && score < 10) {
          score = Math.min(10, score + 1);
        } else if (isRemotePaid && score >= 5 && score < 10) {
          score = Math.min(10, score + 1);
        }

        return {
          name: p.name,
          score,
          remoteEligible: getEligibilityLabel(job),
          reason: rawC.reason || "Evaluated by AI model."
        };
      });

      const bestMatchSanitized = sanitizeBestMatch(parsed.bestMatch, profiles);
      const maxScore = Math.max(...sanitizedCandidates.map(c => c.score || 0), 0);

      return {
        bestMatch: bestMatchSanitized,
        favoredReason: parsed.favoredReason || "Matched candidate skills.",
        maxScore,
        candidates: sanitizedCandidates
      };
    } catch (err) {
      if (err.status === 429) {
        const now = Date.now();
        const previousRetryAt = groqCooldowns.get(modelId) ?? 0;
        const retryAt = Math.max(previousRetryAt, groqRetryAt(err, now));
        groqCooldowns.set(modelId, retryAt);
        if (previousRetryAt <= now) {
          console.warn(`[Score] Groq model ${modelId} rate limited until ${new Date(retryAt).toISOString()}. Using available scoring fallbacks.`);
        }
      } else {
        console.warn(`[Score] Groq model ${modelId} attempt failed for "${job.title}": ${err.message}`);
      }
    }
  }

  // Fallback to Gemini if Groq fails
  if (gemini) {
    try {
      const model = gemini.getGenerativeModel({ model: "gemini-3.5-flash-lite", generationConfig: { temperature: 0.1 } });
      const result = await model.generateContent(prompt);
      const raw = result.response.text().trim();
      const parsed = parseAIJsonResponse(raw);
      if (parsed) {
        const rawCandidates = Array.isArray(parsed.candidates) ? parsed.candidates : [];
        const sanitizedCandidates = profiles.map((p, idx) => {
          const rawC = rawCandidates[idx] || rawCandidates.find(c => (c.name || "").toLowerCase().includes(p.name.split(" ")[0].toLowerCase())) || {};
          let score = typeof rawC.score === "number" ? rawC.score : 4;

          if (isDelhiNCR && score >= 5 && score < 10) {
            score = Math.min(10, score + 1);
          } else if (isRemotePaid && score >= 5 && score < 10) {
            score = Math.min(10, score + 1);
          }

          return {
            name: p.name,
            score,
            remoteEligible: getEligibilityLabel(job),
            reason: rawC.reason || "Evaluated by AI model."
          };
        });

        const bestMatchSanitized = sanitizeBestMatch(parsed.bestMatch, profiles);
        const maxScore = Math.max(...sanitizedCandidates.map(c => c.score || 0), 0);

        console.log(`[Score] ✅ Gemini fallback succeeded for "${job.title}"`);
        return {
          bestMatch: bestMatchSanitized,
          favoredReason: parsed.favoredReason || "Matched candidate skills.",
          maxScore,
          candidates: sanitizedCandidates
        };
      }
    } catch (err) {
      console.warn(`[Score] Gemini fallback attempt failed for "${job.title}": ${err.message}`);
    }
  }

  return evaluateHeuristicScoring(enrichedJob, profiles);
}
