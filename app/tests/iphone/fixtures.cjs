// Fictional API responses for a disposable iOS Simulator. Nothing in this
// directory is packaged by EAS or imported by the app's regular entry point.
const API = 'https://mirra-screen-api.invalid';
const AUTH = 'https://mirra-screen-auth.invalid';
const MARKER = 'mirra-simulator-fixture-only';
const day = 86400000;

function fixtures(now, clock = now) {
  const historyTime = Math.min(now, clock);
  const user = {
    id: '00000000-0000-4000-8000-000000000010', email: 'alex@example.invalid',
    user_metadata: { username: 'Alex' }, app_metadata: { provider: 'email' },
    created_at: new Date(now - 80 * day).toISOString(),
  };
  const session = {
    user, access_token: MARKER, refresh_token: MARKER, token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(now / 1000) + 3600,
  };
  const start = new Date(historyTime);
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
  const elapsed = historyTime - start;
  const conversations = [
    {
      title: 'Coffee with a friend', minutes: 12, speaking: 5, questions: 4,
      observation: 'You asked what made your friend feel welcome.',
      pattern_to_reduce: 'You switched to your own story while they were still talking.',
      thing_to_try_next: 'Ask one follow-up before sharing your own story.',
      transcript: 'Speaker A: How was your first week?\nSpeaker B: The team saved me a seat at lunch.\nSpeaker A: What else made you feel welcome?\nSpeaker B: I was about to tell you about my first meeting.\nSpeaker A: My first meeting was so different.',
    },
    {
      title: 'Weekly team check-in', minutes: 18, speaking: 9, questions: 6,
      observation: 'You invited everyone to share a concern.',
      pattern_to_reduce: 'You answered your own question before anyone else spoke.',
      thing_to_try_next: 'Wait a beat after asking a question.',
      transcript: 'Speaker A: What would help the team get started?\nSpeaker B: A short list of what matters most.',
    },
    {
      title: 'A walk with Maya', minutes: 9, speaking: 3, questions: 3,
      observation: 'You noticed Maya was excited about the hike.',
      pattern_to_reduce: 'You offered advice before asking if she wanted it.',
      thing_to_try_next: 'Ask what kind of support would help.',
      transcript: 'Speaker B: My team is going hiking this weekend. I can’t wait.\nSpeaker A: What are you looking forward to?\nSpeaker B: The view from the ridge.\nSpeaker A: You should bring a spare jacket.',
    },
  ].map(({ title, minutes, speaking, questions, ...content }, index) => {
    const created_at = new Date(historyTime - Math.min(elapsed * (index + 0.5) / 3,
      [60, 2 * 1440 + 45, 4 * 1440 + 127][index] * 60000)).toISOString();
    return {
      id: '00000000-0000-4000-8000-00000000000' + (index + 1),
      session_id: 'example-' + index, user_id: user.id, created_at, ...content,
      stats: {
        metadata: { title, started_at: created_at }, session_duration_minutes: minutes,
        user_speech_duration_minutes: speaking, other_speech_duration_minutes: minutes - speaking,
        talk_listen_ratio: speaking / (minutes - speaking), question_count: questions,
        open_question_count: questions - 1, closed_question_count: 1, interruption_count: index === 0 ? 1 : 0,
        estimated_wpm: 125, total_word_count: speaking * 125, unique_word_count: speaking * 44, filler_counts: [],
      },
    };
  });
  function daily(field) {
    const values = Array(7).fill(0);
    for (const c of conversations) values[Math.floor((Date.parse(c.created_at) - start) / day)] += c.stats[field];
    return values;
  }
  // The service averages the rounded speaking share of each conversation.
  const share = s => Math.round(s.user_speech_duration_minutes * 100 / s.session_duration_minutes);
  const week = {
    week_key: start.toISOString().slice(0, 10), label: 'This week', starts_at: start.toISOString(),
    ends_at: new Date(+start + 7 * day - 1).toISOString(), conversation_count: 3, total_minutes: 39,
    daily_minutes: daily('session_duration_minutes'), daily_questions: daily('question_count'),
    daily_interruptions: daily('interruption_count'), daily_open_questions: daily('open_question_count'),
    daily_closed_questions: daily('closed_question_count'), total_questions: 13, total_open_questions: 10,
    total_closed_questions: 3, interruption_count: 1, average_questions: 4.3, average_session_minutes: 13,
    talk_listen_percent: Math.round(conversations.reduce((sum, c) => sum + share(c.stats), 0) / conversations.length),
    average_wpm: 125, top_fillers: [],
    wins: conversations.map(c => c.observation),
    nudges: conversations.map(c => c.pattern_to_reduce),
    conversations: conversations.map(({ id, created_at, stats: s, thing_to_try_next }) => ({
      id, created_at, title: s.metadata.title, duration_minutes: s.session_duration_minutes,
      talk_listen_percent: share(s),
      question_count: s.question_count, interruption_count: s.interruption_count, tone: 'lavender', note: thing_to_try_next,
    })),
  };

  function search({ query, source }) {
    const term = query.trim().toLowerCase();
    const items = [];
    for (const { id, created_at, stats, transcript } of conversations) {
      const title = stats.metadata.title;
      const inTitle = source !== 'transcript' && title.toLowerCase().includes(term);
      if (!inTitle && source === 'debrief') continue;
      const text = inTitle ? title : transcript;
      const offset = text.toLowerCase().indexOf(term);
      if (offset < 0) continue;
      const excerpt = inTitle ? title : text.split('\n').find(line => line.toLowerCase().includes(term));
      items.push({ id, created_at, title, source: inTitle ? 'title' : 'transcript',
        excerpt, match_start: excerpt.toLowerCase().indexOf(term), match_length: term.length,
        passage: inTitle ? null : offset });
    }
    return { items, next: null };
  }
  // No fallback to a network implementation, even if an unexpected endpoint
  // is added later. Mutations and microphone uploads are deliberately absent.
  async function respond(input, init = {}) {
    const url = new URL(typeof input === 'string' ? input : input.url || input.href);
    const method = init.method || input.method || 'GET';
    const json = (data, status = 200) => new Response(JSON.stringify(data), {
      status, headers: { 'Content-Type': 'application/json' },
    });
    const p = url.pathname;
    if (url.origin === AUTH && method === 'GET' && p === '/auth/v1/user') return json(user);
    if (url.origin === API) {
      if (method === 'POST' && p === '/debriefs/search') return json(search(JSON.parse(init.body)));
      if (method === 'POST' && p === '/reflect') {
        const body = JSON.parse(init.body);
        if (body.conversation_id !== conversations[0].id || body.prompt !== 'Help me practice a follow-up') {
          return json({ detail: 'Unexpected sample context.' }, 400);
        }
        // A scripted response to a fictional prompt. No external model call.
        return json({ used_model: true,
          reply: 'Your friend mentioned that someone saved a seat for them. Stay with that moment.\n\n“What was it like to walk in and see a place waiting for you?”\n\nGive them time to answer before you share your own first-day story.' });
      }
      if (method === 'GET') {
        if (p === '/settings') return json({ coaching_goal: 'general', save_transcripts: true });
        if (p === '/debriefs') return json(conversations.map(({ transcript, ...card }) => card));
        const selected = conversations.find(card => p === '/debriefs/' + card.id);
        if (selected) return json(selected);
        if (p === '/analytics/progress') return json({
          weeks: [week], current_week_index: 0, generated_at: new Date(now).toISOString(),
        });
      }
    }
    return json({ detail: 'Unavailable in the isolated simulator.' }, 503);
  }
  return { session, respond };
}

module.exports = { API, AUTH, MARKER, fixtures };
