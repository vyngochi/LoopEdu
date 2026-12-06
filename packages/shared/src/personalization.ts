import { z } from 'zod';

// Sample answer personalisation (PRD tech 11.3): plain string replacement, never an LLM call.
// City, occupation and hobby come from preset lists with ready-made English phrases (so articles are right);
// the preferred name is inserted as typed, after normalising.

export const PLACEHOLDERS = ['name', 'city', 'occupation', 'hobby'] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];

// Used when a set does not declare a default for a placeholder it uses.
export const FALLBACK_DEFAULTS: Record<Placeholder, string> = {
  name: 'a learner',
  city: 'my city',
  occupation: 'a student',
  hobby: 'reading',
};

/** `key` is what the profile stores, `label` is shown to the learner, `phrase` goes into the sample answer. */
type Preset = { key: string; label: string; phrase: string };

export const CITY_PRESETS = [
  { key: 'hanoi', label: 'Hà Nội', phrase: 'Hanoi' },
  { key: 'ho_chi_minh', label: 'TP. Hồ Chí Minh', phrase: 'Ho Chi Minh City' },
  { key: 'da_nang', label: 'Đà Nẵng', phrase: 'Da Nang' },
  { key: 'hai_phong', label: 'Hải Phòng', phrase: 'Hai Phong' },
  { key: 'can_tho', label: 'Cần Thơ', phrase: 'Can Tho' },
  { key: 'hue', label: 'Huế', phrase: 'Hue' },
  { key: 'nha_trang', label: 'Nha Trang', phrase: 'Nha Trang' },
  { key: 'da_lat', label: 'Đà Lạt', phrase: 'Da Lat' },
  { key: 'other', label: 'Thành phố khác', phrase: 'my hometown' },
] as const satisfies readonly Preset[];

export const OCCUPATION_PRESETS = [
  { key: 'student_it', label: 'Sinh viên CNTT', phrase: 'an IT student' },
  { key: 'student_business', label: 'Sinh viên kinh tế', phrase: 'a business student' },
  { key: 'student', label: 'Sinh viên', phrase: 'a university student' },
  { key: 'high_school', label: 'Học sinh', phrase: 'a high school student' },
  { key: 'office_worker', label: 'Nhân viên văn phòng', phrase: 'an office worker' },
  { key: 'engineer', label: 'Kỹ sư', phrase: 'an engineer' },
  { key: 'teacher', label: 'Giáo viên', phrase: 'a teacher' },
  { key: 'marketer', label: 'Làm marketing', phrase: 'a marketing specialist' },
  { key: 'designer', label: 'Thiết kế', phrase: 'a designer' },
  { key: 'freelancer', label: 'Làm tự do', phrase: 'a freelancer' },
  { key: 'business_owner', label: 'Chủ cơ sở kinh doanh', phrase: 'a small business owner' },
] as const satisfies readonly Preset[];

export const HOBBY_PRESETS = [
  { key: 'reading', label: 'Đọc sách', phrase: 'reading' },
  { key: 'music', label: 'Nghe nhạc', phrase: 'listening to music' },
  { key: 'movies', label: 'Xem phim', phrase: 'watching movies' },
  { key: 'cooking', label: 'Nấu ăn', phrase: 'cooking' },
  { key: 'football', label: 'Đá bóng', phrase: 'playing football' },
  { key: 'travel', label: 'Du lịch', phrase: 'travelling' },
  { key: 'gaming', label: 'Chơi game', phrase: 'playing video games' },
  { key: 'cycling', label: 'Đạp xe', phrase: 'cycling' },
  { key: 'photography', label: 'Chụp ảnh', phrase: 'taking photos' },
  { key: 'gym', label: 'Tập gym', phrase: 'going to the gym' },
] as const satisfies readonly Preset[];

type Keys<T extends readonly Preset[]> = T[number]['key'];
const keysOf = <const T extends readonly Preset[]>(presets: T) => presets.map((p) => p.key) as [Keys<T>, ...Keys<T>[]];

export const CityKeySchema = z.enum(keysOf(CITY_PRESETS));
export const OccupationKeySchema = z.enum(keysOf(OCCUPATION_PRESETS));
export const HobbyKeySchema = z.enum(keysOf(HOBBY_PRESETS));

export const MAX_HOBBIES = 3;
export const PREFERRED_NAME_MAX = 30;

/** Trim, fold to NFC (Vietnamese typed on different keyboards) and collapse runs of spaces. */
export const normalizePreferredName = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ');

// Letters (any script, accents included) and spaces only, so nothing that looks like a placeholder or markup gets in.
const NAME_PATTERN = /^[\p{L}\p{M}]+(?: [\p{L}\p{M}]+)*$/u;

export const PreferredNameSchema = z
  .string()
  .max(PREFERRED_NAME_MAX * 2)
  .transform(normalizePreferredName)
  .refine((s) => s.length >= 1 && s.length <= PREFERRED_NAME_MAX && NAME_PATTERN.test(s), {
    message: `Chỉ dùng chữ cái và khoảng trắng, tối đa ${PREFERRED_NAME_MAX} ký tự`,
  });

type ProfileValues = {
  preferredName?: string | null;
  cityKey?: string | null;
  occupationKey?: string | null;
  hobbyKeys?: readonly string[] | null;
};

const phraseOf = (presets: readonly Preset[], key: string | null | undefined) => presets.find((p) => p.key === key)?.phrase;

/**
 * The profile as placeholder values. A field the learner never set (or cleared, or whose key is no longer in
 * the list) is simply absent, so the set's own default applies (AC-PERSONAL-01).
 */
export function personalValues(p: ProfileValues): Partial<Record<Placeholder, string>> {
  const name = p.preferredName ? normalizePreferredName(p.preferredName) : '';
  const values: Partial<Record<Placeholder, string>> = {
    city: phraseOf(CITY_PRESETS, p.cityKey),
    occupation: phraseOf(OCCUPATION_PRESETS, p.occupationKey),
    hobby: phraseOf(HOBBY_PRESETS, p.hobbyKeys?.find((k) => phraseOf(HOBBY_PRESETS, k))),
  };
  if (name && name.length <= PREFERRED_NAME_MAX && NAME_PATTERN.test(name)) values.name = name;
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v)) as Partial<Record<Placeholder, string>>;
}

/**
 * Replaces `{{key}}` with the learner's value, else the set's default, else the fallback. A placeholder with no
 * value anywhere is removed rather than shown raw (AC-PRACTICE-02: the learner never sees `{{name}}`).
 * One pass, so a value that itself looks like a placeholder is not expanded again.
 */
export function renderPlaceholders(
  text: string,
  defaults: Record<string, string> = {},
  values: Partial<Record<string, string>> = {},
): string {
  return text
    .replace(
      /\{\{\s*([a-z_]+)\s*\}\}/gi,
      (_, key: string) => values[key] ?? defaults[key] ?? FALLBACK_DEFAULTS[key as Placeholder] ?? '',
    )
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}
