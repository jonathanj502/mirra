// Reflect · AI chat — reflect on a conversation with Mirra.
import React, { useEffect, useRef, useState } from 'react';
import {
  View, ScrollView, TextInput, Pressable, StyleSheet,
  KeyboardAvoidingView, Platform, ActivityIndicator,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocalSearchParams, useRouter } from 'expo-router';
import Svg, { Circle, Path } from 'react-native-svg';
import { Body, Serif, SerifItalic, Eyebrow } from '@/components/Typography';
import { RecordingBar } from '@/components/RecordingBar';
import { Icon } from '@/components/Icon';
import { colors, fonts } from '@/theme/tokens';
import { confirmAction } from '@/utils/confirm';
import { SEED_MESSAGES, STARTER_PROMPTS, WEEK_PROMPTS, ChatMessage } from '@/data/reflect';
import { friendlyErrorMessage } from '@/api/http';
import { requestAIConsent } from '@/privacy/aiConsent';
import { fetchDebrief, sendReflection } from '@/api/client';
import { useAuth } from '@/auth/AuthContext';
import { titleForDebrief } from '@/hooks/useDebriefs';

function ChatBubble({ from, text }: ChatMessage) {
  const isYou = from === 'you';
  return (
    <View style={[styles.bubbleRow, { justifyContent: isYou ? 'flex-end' : 'flex-start' }]}>
      <View style={[isYou ? styles.bubbleYou : styles.bubbleAi]}>
        <Body style={[styles.bubbleText, { color: isYou ? '#FBF6EA' : colors.ink }]}>{text}</Body>
      </View>
    </View>
  );
}

function TypingIndicator() {
  return (
    <View style={[styles.bubbleRow, { justifyContent: 'flex-start' }]}>
      <View style={styles.typingBubble}>
        <ActivityIndicator accessibilityLabel="Mirra is thinking" color={colors.terracotta} />
      </View>
    </View>
  );
}

function ContextPill({ subject }: { subject: string }) {
  return (
    <View style={styles.contextPill}>
      <Svg width={22} height={22} viewBox="0 0 22 22">
        <Circle cx={11} cy={11} r={9} fill={colors.terracotta} opacity={0.18} />
        <Path d="M11 6.5 L11 11 L13.5 12.5" stroke={colors.terracotta} strokeWidth={1.6} strokeLinecap="round" fill="none" />
      </Svg>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Body style={styles.contextLabel}>Reflecting on</Body>
        <Serif style={styles.contextSubject}>{subject}</Serif>
      </View>
    </View>
  );
}

export function ReflectScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { id, week } = useLocalSearchParams<{ id?: string; week?: string }>();
  const weekKey = !id ? week : undefined;
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const { accessToken, user } = useAuth();
  const sending = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [failedMessage, setFailedMessage] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>(SEED_MESSAGES);
  const [input, setInput] = useState('');
  const token = useRef(accessToken);
  token.current = accessToken;
  const signedIn = !!accessToken;
  const [subject, setSubject] = useState('recent conversation');
  const [thinking, setThinking] = useState(false);
  const scrollerRef = useRef<ScrollView>(null);

  useEffect(() => {
    if (messages.length > SEED_MESSAGES.length || thinking) scrollerRef.current?.scrollToEnd({ animated: true });
  }, [messages, thinking]);

  useEffect(() => {
    let mounted = true;
    if (!id || !token.current) {
      setSubject('recent conversation');
      return;
    }

    fetchDebrief(token.current, id, false)
      .then((debrief) => {
        if (mounted) setSubject(titleForDebrief(debrief));
      })
      .catch(() => {
        if (mounted) setSubject('recent conversation');
      });

    return () => {
      mounted = false;
    };
  }, [signedIn, user?.id, id]);

  const send = async (text?: string) => {
    const msg = (text ?? input).trim();
    if (!msg || thinking || sending.current || !accessToken || (failedMessage && text !== failedMessage)) return;
    sending.current = true;
    setError(null);
    try {
      if (!await requestAIConsent(user?.id) || !active.current) {
        sending.current = false;
        return;
      }
    } catch (err) {
      setError(friendlyErrorMessage(err, 'Could not save your privacy choice. Please try again.'));
      sending.current = false;
      return;
    }
    if (text === undefined) setInput(current => current.trim() === msg ? '' : current);
    const nextMessages = [...messages, { from: 'you' as const, text: msg }];
    setMessages(nextMessages);
    setThinking(true);
    try {
      if (!accessToken) throw new Error('Missing access token');
      const reply = await sendReflection(accessToken, {
        conversationId: id, weekKey,
        prompt: msg,
        messages: messages.slice(SEED_MESSAGES.length).slice(-12).map((message) => ({
          role: message.from === 'ai' ? 'assistant' : 'user',
          content: message.text,
        })),
      });
      setMessages((m) => [...m, { from: 'ai', text: reply.usedModel ? reply.reply : `General guidance (AI unavailable): ${reply.reply}` }]);
      setFailedMessage(null);
    } catch (err) {
      setMessages(messages);
      setFailedMessage(msg);
      setError(friendlyErrorMessage(err, 'Could not get a reply. Your message and draft are still here.'));
    } finally {
      setThinking(false);
      sending.current = false;
    }
  };

  async function clearChat() {
    if (sending.current || !await confirmAction(
      'Clear this chat?', 'Remove these messages from this session? Your saved conversations and unsent draft will stay.', 'Clear', true
    ) || sending.current || !active.current) return;
    setMessages(SEED_MESSAGES);
    setFailedMessage(null);
    setError(null);
  }

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/');
    }
  };

  const canSend = !!input.trim() && !thinking && !failedMessage;
  const bottomPad = (Platform.OS === 'ios' ? 22 : 18) + insets.bottom;

  return (
    <KeyboardAvoidingView
      style={styles.root}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + 6 }]}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={goBack} hitSlop={8} style={{ minWidth: 44, minHeight: 44, justifyContent: 'center' }}><Icon.back color={colors.muted} /></Pressable>
        <View style={{ alignItems: 'center', gap: 2 }}>
          <Eyebrow>Reflect with</Eyebrow>
          <SerifItalic style={styles.headerName}>Mirra</SerifItalic>
        </View>
        {messages.length > SEED_MESSAGES.length || failedMessage ? (
          <Pressable accessibilityRole="button" accessibilityLabel="Clear chat" onPress={clearChat} disabled={thinking}
            style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}>
            <Body style={{ color: thinking ? colors.muted : colors.terracotta }}>Clear</Body>
          </Pressable>
        ) : <View style={{ width: 44 }} />}
      </View>

      <RecordingBar />

      {/* Messages */}
      <ScrollView keyboardShouldPersistTaps="handled" ref={scrollerRef} style={{ flex: 1 }} contentContainerStyle={styles.messages} showsVerticalScrollIndicator={false}>
        <ContextPill subject={weekKey ? 'Week of ' + weekKey : subject} />
        {weekKey ? <Body style={{ fontSize: 13, color: colors.ink2 }}>
          Weekly coaching uses the selected week’s totals and averages, without individual transcripts.
        </Body> : null}
        <Body style={{ color: colors.muted, fontSize: 12, marginVertical: 12 }}>AI coaching can be wrong. It is not medical or mental-health advice. Chats stay in this session.</Body>
        {error ? <Body accessibilityRole="alert" style={{ color: colors.coral, marginBottom: 12 }}>{error}</Body> : null}
        {messages.map((m, i) => <ChatBubble key={i} from={m.from} text={weekKey && i === 0 && m === SEED_MESSAGES[0]
          ? 'Pick one habit to explore this week. We can look at speaking time, questions or how often you took a turn.' : m.text} />)}
        {failedMessage && !thinking ? (
          <View>
            <ChatBubble from="you" text={failedMessage} />
            <View style={styles.failedActions}>
              <Pressable accessibilityRole="button" accessibilityLabel="Retry failed message" onPress={() => send(failedMessage)} style={styles.failedAction}>
                <Body>Try again</Body>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="Remove failed message" style={styles.failedAction}
                onPress={() => { setFailedMessage(null); setError(null); }}>
                <Body>Remove message</Body>
              </Pressable>
            </View>
          </View>
        ) : null}
        {thinking && <TypingIndicator />}
        {!thinking && !failedMessage && messages.length === SEED_MESSAGES.length && !input && (
          <View style={styles.startersWrap}>
            <Eyebrow style={{ width: '100%' }}>Start a reflection</Eyebrow>
            {(weekKey ? WEEK_PROMPTS : STARTER_PROMPTS).map(prompt => (
              <Pressable accessibilityRole="button" key={prompt} onPress={() => send(prompt)}
                style={({ pressed }) => [styles.starter, pressed && { opacity: 0.7 }]}>
                <Body style={styles.starterText}>{prompt}</Body>
              </Pressable>
            ))}
          </View>
        )}
      </ScrollView>

      {/* Input bar */}
      <View style={[styles.inputBar, { paddingBottom: bottomPad }]}>
        <View style={styles.inputWrap}>
          <TextInput
            accessibilityLabel="Message to Mirra"
            maxLength={1000}
            value={input}
            onChangeText={setInput}
            onSubmitEditing={() => send()}
            placeholder={weekKey ? 'Ask about this week…' : 'Ask about this conversation…'}
            placeholderTextColor={colors.muted}
            style={styles.input}
            returnKeyType="send"
          />
          <Pressable accessibilityRole="button" accessibilityLabel="Send message" onPress={() => send()} disabled={!canSend} style={[styles.sendBtn, { backgroundColor: canSend ? colors.terracotta : 'rgba(42,37,32,0.10)' }]}>
            <Svg viewBox="0 0 20 20" width={16} height={16}>
              <Path d="M3 17L17 10 3 3 4.5 10 3 17z" fill={canSend ? '#FBF6EA' : 'rgba(42,37,32,0.30)'} />
            </Svg>
          </Pressable>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  failedActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 12, marginBottom: 10 },
  failedAction: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 8 },
  root: { flex: 1, backgroundColor: colors.paper },
  header: { paddingHorizontal: 18, paddingBottom: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  headerName: { fontSize: 18, lineHeight: 18, color: colors.ink },
  messages: { padding: 16, paddingTop: 14 },
  bubbleRow: { flexDirection: 'row', marginBottom: 10 },
  bubbleYou: { maxWidth: '78%', backgroundColor: colors.terracotta, paddingVertical: 11, paddingHorizontal: 14, borderRadius: 18, borderBottomRightRadius: 4 },
  bubbleAi: { maxWidth: '78%', backgroundColor: colors.card, paddingVertical: 11, paddingHorizontal: 14, borderRadius: 18, borderBottomLeftRadius: 4, ...{ shadowColor: '#2A2520', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.04, shadowRadius: 2, elevation: 1 } },
  bubbleText: { fontSize: 14, lineHeight: 21 },
  typingBubble: { backgroundColor: colors.card, paddingVertical: 14, paddingHorizontal: 16, borderRadius: 18, borderBottomLeftRadius: 4, flexDirection: 'row', gap: 4, alignItems: 'center' },
  contextPill: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 14, backgroundColor: 'rgba(208,136,102,0.10)', borderRadius: 14, marginBottom: 14 },
  contextLabel: { fontSize: 10, color: colors.muted, letterSpacing: 1, textTransform: 'uppercase' },
  contextSubject: { fontSize: 15, color: colors.ink, marginTop: 2, lineHeight: 17 },
  startersWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingVertical: 16 },
  starter: { minHeight: 44, maxWidth: '100%', justifyContent: 'center', borderWidth: 1, borderColor: colors.hairline, backgroundColor: colors.card, paddingVertical: 8, paddingHorizontal: 14, borderRadius: 24 },
  starterText: { fontSize: 13, lineHeight: 20, color: colors.ink2 },
  inputBar: { paddingHorizontal: 14, paddingTop: 10 },
  inputWrap: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.card, borderRadius: 22, paddingLeft: 16, paddingRight: 6, ...{ shadowColor: '#2A2520', shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.04, shadowRadius: 2, elevation: 1 } },
  input: { flex: 1, minWidth: 0, fontFamily: fonts.body, fontSize: 16, paddingVertical: 16, color: colors.ink },
  sendBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
});
