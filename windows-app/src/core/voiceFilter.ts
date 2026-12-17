import { anyPath, SoundItem } from './models';

export interface VoiceDetectionResult {
  hasVoice: boolean;
  voiceKind?: string;
}

// Exclusions that look vocal at first glance but are actually animals, machines, or nature
const NON_HUMAN_EXCLUSIONS: RegExp[] = [
  /\b(bird|crow|owl|eagle|hawk|duck|chicken|rooster|wolf|dog|cat|lion|tiger|bear|horse|cow|sheep|pig|whale|dolphin|frog|cricket|insect|mosquito|bee|animal|wildlife|monster\s+growl|dragon\s+roar|dino|dinosaur)\b/i,
  /\b(train\s+whistle|steam\s+whistle|kettle\s+whistle|referee\s+whistle|wind\s+howl|wind\s+whisper|engine\s+roar|motor\s+roar|thunder\s+roar|ocean\s+roar|fire\s+roar|tire\s+screech|brake\s+screech|metal\s+screech)\b/i,
  /\b(bird\s+call|mating\s+call|animal\s+call|wolf\s+call|elk\s+call|whale\s+song|bird\s+song)\b/i,
  /\b(chim\s+hót|chó\s+sủa|mèo\s+kêu|sư\s+tử\s+gầm|gầm\s+động\s+cơ|còi\s+tàu|tiếng\s+thú)\b/i,
];

interface VoiceCategoryRule {
  label: string;
  patterns: RegExp[];
}

const VOICE_CATEGORY_RULES: VoiceCategoryRule[] = [
  {
    label: 'Giọng nói / Thoại',
    patterns: [
      /\b(voice|voices|vocal|vocals|vox|speech|speak|speaking|spoken|talk|talking|chatter|dialogue|dialog|narrat\w*|announc\w*|commentar\w*|interview|podcast|monologue|conversat\w*|broadcast|intercom|walkie\s*talkie|radio\s+chatter|radio\s+voice|comms|dispatch|megaphon\w*|pa\s+system|telephone\s+voice|phone\s+voice|robot\s+voice|ai\s+voice|tts|voiceover|voice\s*over|spoken\s+word|greeting|hello|hey\s+there|yeah|whoa)\b/i,
      /(giọng\s*nói|tiếng\s*nói|lời\s*nói|hội\s*thoại|đối\s*thoại|lời\s*thoại|thuyết\s*minh|đọc\s*lời|bình\s*luận|phát\s*thanh|nói\s*chuyện|trò\s*chuyện|gọi\s*điện)/i,
      /(人声|说话|语音|对话|旁白|播音|广播|台词|解说|喊话)/,
    ],
  },
  {
    label: 'Hát / Hợp xướng',
    patterns: [
      /\b(choir|choral|sing|singing|singer|vocalist|acapella|a\s*capella|soprano|mezzo|opera|hymn|lullaby|chant|chanting|gregorian|gospel|rap|rapping|rapper|beatbox|yodel|humming|vocal\s+chop|vocal\s+chops|vocal\s+pad|vocal\s+swell|vocal\s+loop|vocal\s+hook|vocal\s+fx)\b/i,
      /(tiếng\s*hát|giọng\s*hát|ca\s*sĩ|hợp\s*xướng|đồng\s*ca|ngâm\s*thơ|hát\s*ru|ngân\s*nga|đọc\s*rap)/i,
      /(合唱|歌声|唱歌|女高音|男高音|咏叹|吟唱|唱诗)/,
    ],
  },
  {
    label: 'Cảm xúc (Cười / Khóc / Hét)',
    patterns: [
      /\b(laugh|laughs|laughing|laughter|giggle|giggling|chuckle|cackle|snicker|cry|crying|sob|sobbing|weep|weeping|wail|scream|screams|screaming|shriek|yell|yelling|shout|shouting|holler|groan|groaning|moan|moaning|grunt|grunting|gasp|gasping|sigh|sighing|cough|coughing|sneeze|sneezing|yawn|yawning|snore|snoring|hiccup|burp|belch|spit|kiss|kissing|smooch|giggle|cheer|cheering|boo|booing|pain\s+grunt|effort\s+grunt|fight\s+grunt|battle\s+cry|war\s+cry)\b/i,
      /(tiếng\s*cười|cười\s*lớn|cười\s*khúc\s*khích|tiếng\s*khóc|khóc\s*lóc|nức\s*nở|la\s*hét|gào\s*thét|tiếng\s*hét|hét\s*lên|rên\s*rỉ|thở\s*dài|hắt\s*hơi|tiếng\s*ho|ngáy\s*ngủ|nấc\s*cụt|tiếng\s*hôn|hú\s*hét)/i,
      /(笑声|大笑|窃笑|哭声|哭泣|尖叫|呐喊|惨叫|呻吟|叹气|咳嗽|打喷嚏|打呼噜|打鼾|哈欠|亲吻)/,
    ],
  },
  {
    label: 'Hơi thở / Thì thầm',
    patterns: [
      /\b(whisper|whispers|whispering|breath|breathe|breathing|breathy|pant|panting|inhale|exhale|hyperventilat\w*|throat\s+clear|clear\s+throat|swallow|heartbeat\s+breath)\b/i,
      /(thì\s*thầm|xì\s*xào|hơi\s*thở|thở\s*gấp|thở\s*dốc|thở\s*hổn\s*hển|hít\s*vào|thở\s*ra|tằng\s*hắng)/i,
      /(呼吸|喘息|喘气|耳语|低语|窃窃私语)/,
    ],
  },
  {
    label: 'Đám đông / Khán giả',
    patterns: [
      /\b(crowd|crowds|audience|applause|ovation|walla|murmur|murmuring|babble|gossip|cheering\s+crowd|stadium\s+crowd|party\s+crowd|restaurant\s+walla|cafe\s+walla|market\s+crowd|street\s+crowd|protest|riot|mob|people\s+talking|people\s+chatting|group\s+laugh|public\s+space)\b/i,
      /(đám\s*đông|khán\s*giả|vỗ\s*tay|hò\s*reo|cổ\s*vũ|ồn\s*ào\s*người|tiếng\s*người|nhiều\s*người|quán\s*cà\s*phê|chợ\s*đông)/i,
      /(人群|观众|掌声|欢呼|喧哗|嘈杂|起哄|喝彩)/,
    ],
  },
  {
    label: 'Nhân vật / Tiếng người',
    patterns: [
      /\b(human|humans|person|people|man|men|woman|women|male|female|boy|boys|girl|girls|baby|babies|infant|toddler|child|children|kid|kids|teen|elder|old\s+man|old\s+woman|guy|guys|lady|ladies|soldier\s+voice|zombie|zombies|ghoul|witch\s+laugh|demon\s+voice|monster\s+voice|ghost\s+voice|character\s+voice)\b/i,
      /(người\s*nói|con\s*người|trẻ\s*em|em\s*bé|trẻ\s*con|đàn\s*ông|phụ\s*nữ|con\s*gái|con\s*trai|nam\s*giới|nữ\s*giới|ông\s*già|bà\s*già|ma\s*cười|tiếng\s*ma)/i,
      /(男声|女声|童声|婴儿|小孩|儿童|男人|女人|老人|丧尸)/,
    ],
  },
];

function normalizeForVoiceMatch(raw: string): string {
  return raw
    .replace(/[\\/_.\-+()[\]{}]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Fast, zero-I/O human-voice SFX detector based on filename, category, pack, and folder path.
 * Runs in < 0.01ms per item so 20,000+ SFX can be tagged and filtered instantaneously.
 */
export function detectHumanVoice(text: string, folderHint = ''): VoiceDetectionResult {
  const combined = normalizeForVoiceMatch(`${text} ${folderHint}`);
  if (!combined) return { hasVoice: false };

  // Check explicit non-human exclusions first (unless explicit voice/vocal/human/crowd keyword is also present)
  const hasExplicitHuman = /\b(human|voice|vocal|vox|speech|talk|talking|choir|crowd|audience|laugh|cry|scream|whisper|dialogue|dialog|narrat|singer|singing|baby|child|woman|man)\b|(tiếng\s*người|giọng\s*nói|đám\s*đông|hợp\s*xướng|人声|说话|人群)/i.test(
    combined
  );
  if (!hasExplicitHuman && NON_HUMAN_EXCLUSIONS.some((rx) => rx.test(combined))) {
    return { hasVoice: false };
  }

  for (const rule of VOICE_CATEGORY_RULES) {
    if (rule.patterns.some((rx) => rx.test(combined))) {
      return { hasVoice: true, voiceKind: rule.label };
    }
  }

  return { hasVoice: false };
}

/**
 * Classifies a SoundItem (works both at scan-time and instantaneously on legacy cached items).
 */
export function classifySoundVoice(it: Pick<SoundItem, 'name' | 'rawName' | 'category' | 'subcategory' | 'pack' | 'variants' | 'singlePath' | 'hasHumanVoice' | 'voiceKind'>): VoiceDetectionResult {
  if (typeof it.hasHumanVoice === 'boolean') {
    return { hasVoice: it.hasHumanVoice, voiceKind: it.voiceKind };
  }
  const sample = anyPath(it as SoundItem);
  // Extract last 2 folder names from sample path for folder-based vocal cues (e.g. ".../Vocals/01.wav")
  let folderHint = '';
  if (sample) {
    const parts = sample.split(/[\\/]+/);
    if (parts.length >= 2) {
      folderHint = parts.slice(Math.max(0, parts.length - 3), parts.length - 1).join(' ');
    }
  }
  const text = `${it.name} ${it.rawName || ''} ${it.category} ${it.subcategory || ''}`;
  return detectHumanVoice(text, folderHint);
}
