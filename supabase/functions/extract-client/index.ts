import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const PROVINCES = [
  'Gauteng', 'KZN', 'Free State', 'Limpopo', 'Mpumalanga',
  'Western Cape', 'Eastern Cape', 'North West', 'Northern Cape',
];

const REASONS_FOR_CONTACT = [
  'Unwanted pregnancy (abortion services)',
  'Unwanted pregnancy (adoption services)',
  'Pregnancy support',
  'Pregnancy test',
  'Wanting to fall pregnant',
  'Post abortion counselling',
  'Failed abortion',
  'Enquiring about services',
  'Other',
];

const AT_HOME_ABORTION_FACTS = 'At Home Abortion Facts';

function normalizeHowFoundUs(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase().replace(/[-‐‑–—]/g, ' ').replace(/\s+/g, ' ').replace(/[.!]+$/, '').trim();
  if (/^(?:at )?home abortion(?: facts?)?$/.test(normalized)) {
    return AT_HOME_ABORTION_FACTS;
  }
  return value.trim() || null;
}

function cleanText(value: unknown): string | null {
  return typeof value === 'string' ? value.trim() || null : null;
}

function normalizeReferral(value: unknown): string | null {
  const name = cleanText(value);
  if (name && /^pearl['’]?s?\s+office\.?$/i.test(name)) return "Pearl's Office";
  return name;
}

const MADE_CONTACT_OPTIONS = ['Yes', 'No', 'Partially', 'Planning to', 'Not sure'];
const DECISION_OPTIONS = ['P', 'AB-P', 'AD-P', 'MIS', 'AB-AB', 'Other', 'Unknown'];

function resolveDecision(value: unknown, evidenceValue: unknown, chat: string): string | null {
  const rawDecision = cleanText(value);
  const decision = DECISION_OPTIONS.find(option => option.toLowerCase() === rawDecision?.toLowerCase());
  const evidence = cleanText(evidenceValue);
  if (!decision || !evidence) return null;
  const comparable = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!comparable(chat).includes(comparable(evidence)) || evidence.endsWith('?')) return null;
  return decision;
}

const HOW_FOUND_OPTIONS = [
  AT_HOME_ABORTION_FACTS,
  'Facebook',
  'Instagram',
  'Word of mouth',
  'Internet search',
  'Other social media',
  'Referral',
  'Other',
  'WhatsApp',
  'Unknown',
];

function resolveHowFoundUs(value: unknown, evidenceValue: unknown, chat: string): string {
  const source = normalizeHowFoundUs(value);
  const option = HOW_FOUND_OPTIONS.find(item => item.toLowerCase() === source?.toLowerCase());
  const evidence = cleanText(evidenceValue);
  if (!option || option === 'Unknown' || !evidence) return 'Unknown';

  // Do not use the platform name from an unanswered staff or automatic greeting.
  const comparable = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!comparable(chat).includes(comparable(evidence))) return 'Unknown';
  if (/\?$|\bhow (?:did|do|have) you (?:find|hear)|\bhow you found\b|\bhow you heard\b/i.test(evidence)) return 'Unknown';
  return option;
}

function resolveMessengerTimestamp(line: string, localNow: Date): { date: string; time: string } | null {
  const match = line.trim().match(/^(today|yesterday|sun(?:day)?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?)[,\s]+(\d{1,2}):([0-5]\d)(?:\s*(am|pm))?$/i);
  if (!match) return null;
  const label = match[1].toLowerCase();
  let hours = Number(match[2]);
  const minutes = Number(match[3]);
  const period = match[4]?.toLowerCase();
  if (period) {
    if (hours < 1 || hours > 12) return null;
    hours = (hours % 12) + (period === 'pm' ? 12 : 0);
  } else if (hours > 23) return null;

  let daysAgo = label === 'yesterday' ? 1 : 0;
  if (label !== 'today' && label !== 'yesterday') {
    const weekdays = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    const target = weekdays.indexOf(label.slice(0, 3));
    daysAgo = (localNow.getUTCDay() - target + 7) % 7;
    if (daysAgo === 0 && hours * 60 + minutes > localNow.getUTCHours() * 60 + localNow.getUTCMinutes()) daysAgo = 7;
  }
  const date = new Date(localNow.getTime());
  date.setUTCDate(date.getUTCDate() - daysAgo);
  return {
    date: date.toISOString().slice(0, 10),
    time: `${String(hours).padStart(2, '0')}:${match[3]}`,
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  try {
    const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
    if (!apiKey) {
      return new Response(
        JSON.stringify({ error: "ANTHROPIC_API_KEY not configured." }),
        { status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const { chat } = await req.json();
    if (!chat) {
      return new Response(
        JSON.stringify({ error: "No chat text provided" }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Fetch referral centres from DB for province lookup
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const db = createClient(supabaseUrl, supabaseKey);
    const { data: centreRows } = await db
      .from("phsa_referral_centres")
      .select("name, province");

    const centres = (centreRows ?? []) as { name: string; province: string | null }[];
    const centreNames = centres.map(c => c.name);

    // Build lookup: lowercase name → province
    const centreLookup: Record<string, string> = {};
    for (const c of centres) {
      if (c.province) centreLookup[c.name.toLowerCase()] = c.province;
    }

    // Messenger's relative weekday labels are based on the importer's South African calendar (UTC+02:00).
    const localNow = new Date(Date.now() + 2 * 60 * 60 * 1000);
    const today = localNow.toISOString().slice(0, 10);
    const chatLines = String(chat).split(/\r?\n/);
    const firstTimestamp = resolveMessengerTimestamp(chatLines.find(line => line.trim()) ?? '', localNow);
    const normalizedChat = chatLines.map(line => {
      const stamp = resolveMessengerTimestamp(line, localNow);
      return stamp ? stamp.date + ' ' + stamp.time : line;
    }).join('\n');

    const prompt = `You are a data extraction assistant for Pregnancy Help South Africa (PHSA). Extract client information from this conversation and return ONLY a JSON object.

IMPORTANT — the chat may be in different formats:
- Facebook Messenger: "[Name]: message" or "Name\nmessage"  
- WhatsApp export: "DD Mon YYYY, HH:MM - Name: message" or lines with date/time then name then message
- Raw paste: name appears on its own line, followed by their messages
- The PHSA volunteer/staff often says "Hello [name]" or "Hi [name]" — use this to confirm the client name
- Look for the person who is NOT the PHSA volunteer/staff as the client

Return exactly these keys:
- clientName: string or null — the client's full name (the person seeking help, NOT the PHSA volunteer). Look for: standalone name lines, "[Name]:" prefix, "Hello [Name]" greetings from staff, or sender names in timestamps like "DD Mon YYYY, HH:MM - ClientName: message"
- firstContactDate: ISO date string YYYY-MM-DD or null — the date of the FIRST message in the conversation. Recent Messenger day-only timestamps have been expanded to full dates against the South African calendar; today is ${today}. Use the first message timestamp, not the import date. Look carefully for date stamps like "27 May 2026", "2026-05-27", "27/05/2026" anywhere in the text
- firstContactTime: string HH:MM (24-hour) or null — the time of the FIRST message. Look for times appearing next to date stamps, e.g. "27 May 2026, 17:32" → "17:32", "2026-05-27 09:15" → "09:15", "[09:34]" → "09:34", "19:17 -" → "19:17". Always return in HH:MM 24-hour format
- age: string or null — client's age as a number string or "Unknown"
- sex: "F", "M", "Unknown", or null
- reasonForContact: string or null — must exactly match one of: ${JSON.stringify(REASONS_FOR_CONTACT)}
- howFoundUs: string — must exactly match one of: ${JSON.stringify(HOW_FOUND_OPTIONS)}. Default to Unknown unless the client explicitly states how they found PHSA.
- howFoundEvidence: string or null — exact verbatim words from the CLIENT's message that establish how they found PHSA. Quote the full relevant answer without paraphrasing (a one-word answer is valid if it directly answers the referral-source question). If the client never answers the question or the source is unclear, return null. This is not a notes summary.
- phoneNumber: string or null
- country: string or null — the client's current country of residence, e.g. "South Africa", "Kenya"; use the full country name. Do not confuse PHSA's location or the referral centre's country with the client's location. If the client's country is not established, use null.
- locality: string or null — the client's city, town, county or region as stated, e.g. "Ruiru, Kiambu County".
- province: string or null — South African province only; must exactly match one of: ${JSON.stringify(PROVINCES)}. Use null for clients outside South Africa.
- referral1: string or null — the first actual onward referral destination from PHSA. Accept the name of ANY organisation, individual counsellor or office, including those outside South Africa and not in the list. Known centres (examples, not exhaustive): ${JSON.stringify(centreNames.slice(0, 40))}
- referral2: string or null — a second distinct actual onward referral destination if applicable. Do not list a proposed referral that was replaced by a later correction.
- madeContactWithPC: string or null — whether the client actually made contact with a referred pregnancy centre, counsellor, office or other onward support organisation. Must exactly match one of: ${JSON.stringify(MADE_CONTACT_OPTIONS)}.
- decision: string or null — the client's latest explicitly stated pregnancy decision or confirmed outcome. Must exactly match one of: ${JSON.stringify(DECISION_OPTIONS)}. Use AB-P for abortion-minded clients who subsequently decide to keep their baby; P for parenting where there is no initial intention to have an abortion; AD-P for an explicit adoption plan; MIS for confirmed miscarriage; AB-AB for an explicitly attempted or completed abortion; Other for a confirmed decision/outcome not represented by these codes; Unknown for explicit indecision or uncertain outcome. Use null if no decision or outcome is established.
- decisionEvidence: string or null — exact verbatim words from the conversation that establish the client's latest decision/outcome (prefer the client's own words); no paraphrase. If nothing is established return null. A short unambiguous reply to a decision question is valid.
- notes: string or null — brief summary of the conversation

Rules:
- Return ONLY valid JSON, no markdown, no explanation, no code fences
- For dropdown fields, value MUST exactly match the listed options or be null
- howFoundUs identifies how the client found PHSA, NOT the channel used for this conversation. Neither Facebook Messenger nor WhatsApp implies the source. A volunteer or automated greeting asking how the client found the Facebook page is NOT evidence. An unanswered question, a greeting or a mention of Facebook/WhatsApp by staff must result in Unknown. If the client responds to other questions (age, pregnancy, etc.) but not how they found PHSA, return Unknown and null howFoundEvidence, never Facebook or WhatsApp. Only classify a named source when the client's own response explicitly establishes it. A known referral source requires a matching verbatim howFoundEvidence quote.
- When the client says they were referred by, sent by, got our number from, or found us through "AT HOME ABORTION FACTS", "home abortion", or "at home abortion", set howFoundUs to exactly "At Home Abortion Facts". Match these names regardless of capitalisation, extra spaces or hyphens. A short answer such as "home abortion" to a question about how they found PHSA also counts.
- An explicit At Home Abortion Facts referral takes precedence over generic labels such as Facebook, Other social media, or Referral, even when the conversation is on Facebook or WhatsApp.
- Do not infer this referral from a general request for or discussion of abortion at home. A staff question mentioning the organisation without client confirmation, or an explicit denial of that referral, does not establish the source.
- This incoming referral belongs in howFoundUs. Do not put it in referral1 or referral2 unless PHSA separately refers the client onward to that organisation.
- For location, prefer the client's explicit location even if a phone number looks South African. Record other countries in country and their city or county in locality, not province.
- When PHSA corrects or replaces an earlier proposed referral, extract the final destination. "Pearl's office", "Pearl’s Office" or "Pearls Office" should be recorded as "Pearl's Office", including when a follow-up asks whether Pearl's office called. Record it as an onward referral even if contact has not yet been confirmed. Do not infer that the client made contact from a follow-up question alone.
- Treat "home abortion fact" (singular) as another alias for "At Home Abortion Facts" when used as a referral source.
- For madeContactWithPC, review all follow-up messages and distinguish a referral from actual contact. Set Yes when the client confirms speaking to, messaging with, meeting, or receiving a call/reply from the referred centre (including Door of Hope), even if the centre initiated the contact. A clear yes in response to a question about whether they contacted the centre or whether the centre called them is confirmation. If notes describe confirmed contact, the field must also be Yes.
- Set Partially for an explicit attempt to reach the centre without successful two-way contact; Planning to for stated intent to contact them; No for an explicit confirmation that contact has not occurred; Not sure for explicit uncertainty. If a centre is merely recommended, a number is shared, a referral is made by PHSA, or the client says only that they will contact them, never infer Yes. Mere referral or a follow-up question without an answer is not evidence of contact. Use null when no status is established. Prefer the latest explicit update when the status changes.
- Determine decision from the entire conversation, including the final follow-up messages. A confirmed later decision takes precedence over an earlier intention or an interim option considered. When a client initially wanted/planned an abortion but later explicitly says she has decided to keep her baby, record AB-P even if she considered adoption in between. If she explicitly decides to keep/raise her baby and there is no prior abortion intent, record P. Do not infer parenting, abortion prevention, adoption, miscarriage or abortion from PHSA's advice, a referral, lack of access, questions, silence or a tentative discussion alone. A request for abortion information or a referral alone is not an attempted abortion. Do not infer a medical outcome or which organisation caused a decision. If the notes describe an established decision, the decision field must agree and decisionEvidence must be verbatim.
- If a field cannot be determined, use null
- Pay special attention to extracting the clientName and firstContactDate — these are the most important fields

Chat:
${normalizedChat}`;

    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: "claude-opus-4-7",
        max_tokens: 1024,
        messages: [{ role: "user", content: prompt }],
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Anthropic API error: ${res.status} ${errText}`);
    }

    const anthropicData = await res.json();
    const raw = anthropicData.content?.[0]?.text ?? "{}";

    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(raw.trim());
    } catch {
      const match = raw.match(/\{[\s\S]*\}/);
      if (match) parsed = JSON.parse(match[0]);
    }

    const referral1 = normalizeReferral(parsed.referral1);
    const referral2 = normalizeReferral(parsed.referral2);
    let country = cleanText(parsed.country);
    if (country && /^(south africa|sa|rsa)$/i.test(country)) country = 'South Africa';
    const foreign = country !== null && country !== 'South Africa';
    let province = foreign ? null : cleanText(parsed.province);
    if (province && !PROVINCES.includes(province)) province = null;

    // Auto-fill a South African province only for local or unknown-country referrals.
    if (!foreign && !province && referral1) {
      province = centreLookup[referral1.toLowerCase()] ?? null;
    }
    if (!foreign && !province && referral2) {
      province = centreLookup[referral2.toLowerCase()] ?? null;
    }
    if (province && !PROVINCES.includes(province)) province = null;
    if (!country && province) country = 'South Africa';

    const result = {
      clientName:        (parsed.clientName as string | null) ?? null,
      firstContactDate:  firstTimestamp?.date ?? (parsed.firstContactDate as string | null) ?? today,
      firstContactTime:  firstTimestamp?.time ?? (parsed.firstContactTime as string | null) ?? null,
      age:               (parsed.age != null ? String(parsed.age) : null),
      sex:               (parsed.sex as string | null) ?? null,
      reasonForContact:  (parsed.reasonForContact as string | null) ?? null,
      howFoundUs:        resolveHowFoundUs(parsed.howFoundUs, parsed.howFoundEvidence, String(chat)),
      phoneNumber:       (parsed.phoneNumber as string | null) ?? null,
      country,
      locality:           cleanText(parsed.locality),
      province,
      referral1,
      referral2,
      madeContactWithPC: MADE_CONTACT_OPTIONS.find(option => option.toLowerCase() === cleanText(parsed.madeContactWithPC)?.toLowerCase()) ?? null,
      decision:          resolveDecision(parsed.decision, parsed.decisionEvidence, String(chat)),
      notes:             (parsed.notes as string | null) ?? null,
    };

    return new Response(
      JSON.stringify(result),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return new Response(
      JSON.stringify({ error: msg }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
