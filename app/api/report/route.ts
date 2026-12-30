import { createClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';

const supabaseAdmin = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

// Statuts acceptés par la base (contrainte matches_status_check)
const STATUTS_VALIDES = [
  'scheduled',
  'live',
  'halftime',
  'extra_time',
  'penalties',
  'finished',
  'postponed',
];

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Comparaison du token à temps constant (évite de deviner le token caractère par caractère)
function tokenValide(request: Request): boolean {
  const attendu = process.env.REPORT_TOKEN;
  if (!attendu) return false;

  const auth = request.headers.get('authorization') || '';
  const recu = auth.replace(/^Bearer\s+/i, '').trim();

  const a = Buffer.from(recu);
  const b = Buffer.from(attendu);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function echapperHtml(texte: string): string {
  return texte.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function envoyerTelegram(texte: string) {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!botToken || !chatId) {
    console.warn('Telegram non configuré : variables manquantes');
    return;
  }

  try {
    const reponse = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: texte, parse_mode: 'HTML' }),
    });
    if (!reponse.ok) {
      // Telegram a répondu mais refusé le message (mauvais chat, bot retiré, jeton changé...)
      const detail = await reponse.text();
      console.error('Telegram a refusé le message :', reponse.status, detail);
    }
  } catch (erreur) {
    // une notif Telegram ratée ne doit jamais faire échouer la mise à jour du score
    console.error('Telegram injoignable :', erreur instanceof Error ? erreur.message : 'erreur inconnue');
  }
}

function messagePourAction(
  action: string,
  home: string,
  away: string,
  homeScore: number,
  awayScore: number
): string | null {
  const h = echapperHtml(home);
  const a = echapperHtml(away);
  switch (action) {
    case 'but':
      return `⚽ BUT ! <b>${h} ${homeScore} - ${awayScore} ${a}</b>`;
    case 'debut_match':
      return `🟢 Ça commence : <b>${h}</b> vs <b>${a}</b> !`;
    case 'mi_temps':
      return `⏸️ Mi-temps : <b>${h} ${homeScore} - ${awayScore} ${a}</b>`;
    case 'fin_match':
      return `🏁 Fin du match : <b>${h} ${homeScore} - ${awayScore} ${a}</b>`;
    default:
      return null; // ex: correction_score → pas de notif, pour éviter le bruit
  }
}

function scoreValide(valeur: unknown): number | null {
  if (typeof valeur !== 'number' || !Number.isInteger(valeur)) return null;
  if (valeur < 0 || valeur > 99) return null;
  return valeur;
}

// Vérifie et nettoie les champs envoyés. Retourne soit le patch propre, soit un message d'erreur.
function nettoyerPatch(
  patch: Record<string, unknown>
): { ok: true; data: Record<string, unknown> } | { ok: false; erreur: string } {
  const propre: Record<string, unknown> = {};

  if ('home_score' in patch) {
    const v = scoreValide(patch.home_score);
    if (v === null) return { ok: false, erreur: 'home_score invalide (entier de 0 à 99)' };
    propre.home_score = v;
  }
  if ('away_score' in patch) {
    const v = scoreValide(patch.away_score);
    if (v === null) return { ok: false, erreur: 'away_score invalide (entier de 0 à 99)' };
    propre.away_score = v;
  }
  if ('status' in patch) {
    if (typeof patch.status !== 'string' || !STATUTS_VALIDES.includes(patch.status)) {
      return { ok: false, erreur: 'status invalide' };
    }
    propre.status = patch.status;
  }
  if ('minute' in patch) {
    const m = patch.minute;
    if (m === null || m === '') {
      propre.minute = null;
    } else if (typeof m === 'number' || typeof m === 'string') {
      const texte = String(m).trim();
      if (texte.length > 10) return { ok: false, erreur: 'minute invalide (10 caractères maximum)' };
      propre.minute = texte;
    } else {
      return { ok: false, erreur: 'minute invalide' };
    }
  }

  if (Object.keys(propre).length === 0) {
    return { ok: false, erreur: 'Aucun champ valide à mettre à jour' };
  }
  return { ok: true, data: propre };
}

// Liste des matchs à venir / en cours
export async function GET(request: Request) {
  if (!tokenValide(request)) {
    return NextResponse.json({ error: 'Code invalide' }, { status: 401 });
  }

  const { data, error } = await supabaseAdmin
    .from('matches')
    .select(
      `*,
      home_team:teams!matches_home_team_id_fkey(id,name,abbreviation),
      away_team:teams!matches_away_team_id_fkey(id,name,abbreviation)`
    )
    .in('status', ['scheduled', 'live'])
    .order('match_date', { ascending: true });

  if (error) {
    console.error('Erreur GET /api/report :', error.message);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }
  return NextResponse.json({ matches: data });
}

// Mise à jour d'un match (score, statut, minute) + notification Telegram
export async function POST(request: Request) {
  if (!tokenValide(request)) {
    return NextResponse.json({ error: 'Code invalide' }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Corps de requête illisible' }, { status: 400 });
  }

  const { match_id, patch, action } = body;

  if (typeof match_id !== 'string' || !UUID_REGEX.test(match_id)) {
    return NextResponse.json({ error: 'match_id invalide' }, { status: 400 });
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return NextResponse.json({ error: 'Requête incomplète' }, { status: 400 });
  }

  const resultat = nettoyerPatch(patch as Record<string, unknown>);
  if (!resultat.ok) {
    return NextResponse.json({ error: resultat.erreur }, { status: 400 });
  }
  const patchNettoye = resultat.data;

  // Action : texte court, lettres/chiffres/_/- uniquement
  const actionPropre =
    typeof action === 'string' && /^[a-z0-9_-]{1,40}$/i.test(action) ? action : null;

  const { data: match, error } = await supabaseAdmin
    .from('matches')
    .update(patchNettoye)
    .eq('id', match_id)
    .select(
      `*,
      home_team:teams!matches_home_team_id_fkey(name),
      away_team:teams!matches_away_team_id_fkey(name)`
    )
    .single();

  if (error) {
    if (error.code === 'PGRST116') {
      return NextResponse.json({ error: 'Match introuvable' }, { status: 404 });
    }
    console.error('Erreur POST /api/report :', error.message);
    return NextResponse.json({ error: 'Erreur serveur' }, { status: 500 });
  }

  const ip = (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || null;

  await supabaseAdmin.from('activity_logs').insert({
    user_email: 'reporter-token',
    action: actionPropre ?? 'report_update',
    entity_type: 'match',
    entity_id: match_id,
    details: { ...patchNettoye, ip },
  });

  if (match && actionPropre) {
    const texte = messagePourAction(
      actionPropre,
      match.home_team?.name ?? '?',
      match.away_team?.name ?? '?',
      match.home_score,
      match.away_score
    );
    if (texte) await envoyerTelegram(texte);
  }

  return NextResponse.json({ ok: true });
}
