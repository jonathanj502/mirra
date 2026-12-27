// Seed content for the Reflect AI chat screen.

export interface ChatMessage {
  from: 'ai' | 'you';
  text: string;
}

export const SEED_MESSAGES: ChatMessage[] = [
  { from: 'ai', text: 'I can help you reflect on a saved conversation or on a moment you remember. What would you like to look at first?' },
];

export const STARTER_PROMPTS: string[] = [
  'What would be worth noticing?',
  'What did I do well?',
  'How can I ask better questions?',
  'Help me practice a follow-up',
];

export const WEEK_PROMPTS = [
  'What stands out this week?',
  'How should I interpret my speaking share?',
  'Suggest one small experiment for next week',
];
