"use client";

import {
  CITY_PRESETS,
  CityKeySchema,
  HobbyKeySchema,
  OccupationKeySchema,
  HOBBY_PRESETS,
  MAX_HOBBIES,
  OCCUPATION_PRESETS,
  PREFERRED_NAME_MAX,
  PreferredNameSchema,
  isOnboarded,
  type ExamTrack,
  type Level,
  type MeResponse,
  VOICE_POLICY_VERSION,
  type VoiceEligibility,
} from "@loopedu/shared";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { LEVEL_LABEL } from "@/components/practice/player-state";
import {
  ArrowLeftIcon,
  Banner,
  Button,
  Checkbox,
  Dialog,
  SegmentedControl,
  SelectField,
  Skeleton,
  TextField,
  buttonClass,
  useToast,
} from "@/components/shared";
import { ApiRequestError } from "@/lib/api";
import { getMe, updateProfile } from "@/lib/auth";
import { VOICE_POLICY_VI } from "@/components/practice/consent-dialog";
import { deleteVoiceData, getEligibility, setConsent } from "@/lib/voice";

const TRACKS = [
  { value: "ielts", label: "IELTS" },
  { value: "toeic", label: "TOEIC" },
] as const satisfies readonly { value: ExamTrack; label: string }[];

const LEVELS = (Object.keys(LEVEL_LABEL) as Level[]).map((value) => ({ value, label: LEVEL_LABEL[value] }));

type Form = { track: ExamTrack; level: Level | ""; name: string; city: string; occupation: string; hobbies: string[] };

const fromProfile = (p: MeResponse["profile"]): Form => ({
  track: p.examTrack ?? "ielts",
  level: (p.level as Level | null) ?? "",
  name: p.preferredName ?? "",
  city: p.cityKey ?? "",
  occupation: p.occupationKey ?? "",
  hobbies: p.hobbyKeys,
});

/**
 * Thiết lập: lộ trình (B30) và thông tin cá nhân hóa bài mẫu (B21). Mọi trường cá nhân hóa đều tùy chọn; để trống
 * thì bài mẫu dùng giá trị mặc định của bộ đề. Đổi lộ trình không xóa lịch ôn của lộ trình cũ.
 */
/** Dữ liệu giọng nói (PRD 7.7): xem chính sách, rút lại đồng ý, xóa toàn bộ bản ghi và kết quả chấm. */
function VoiceDataSection() {
  const toast = useToast();
  const [elig, setElig] = useState<VoiceEligibility | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getEligibility().then(setElig, () => undefined);
  }, []);

  async function run(job: () => Promise<unknown>, ok: string) {
    setBusy(true);
    try {
      await job();
      toast(ok, "success");
    } catch {
      toast("Chưa thực hiện được. Kiểm tra mạng rồi thử lại.", "error");
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  }

  return (
    <section aria-labelledby="voice-title" className="flex flex-col gap-3">
      <h2 id="voice-title" className="type-title text-heading">
        Dữ liệu giọng nói
      </h2>
      <ul className="type-caption flex list-disc flex-col gap-1 pl-5 text-fg-secondary">
        {VOICE_POLICY_VI.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
      <p className="type-caption text-fg-secondary">
        {elig?.consent === "granted" ? "Bạn đang cho phép xử lý giọng nói." : "Bạn chưa cho phép xử lý giọng nói. Mình sẽ hỏi trước lần ghi âm đầu tiên."}
      </p>
      <div className="flex flex-wrap gap-2">
        {elig?.consent === "granted" && (
          <Button variant="outline" size="s" disabled={busy} onClick={() => void run(async () => setElig(await setConsent("revoke", VOICE_POLICY_VERSION)), "Đã rút lại đồng ý.")}>
            Rút lại đồng ý
          </Button>
        )}
        <Button variant="danger" size="s" disabled={busy} onClick={() => setConfirm(true)}>
          Xóa toàn bộ dữ liệu giọng nói
        </Button>
      </div>
      <Dialog
        open={confirm}
        variant="alert"
        onClose={() => setConfirm(false)}
        title="Xóa toàn bộ dữ liệu giọng nói?"
        description="File ghi âm, transcript và kết quả chấm sẽ bị xóa và không khôi phục được. Lịch sử luyện và lịch ôn vẫn giữ nguyên."
        actions={
          <>
            <Button variant="outline" autoFocus onClick={() => setConfirm(false)}>
              Giữ lại
            </Button>
            <Button variant="danger" loading={busy} onClick={() => void run(deleteVoiceData, "Đã xóa dữ liệu giọng nói.")}>
              Xóa
            </Button>
          </>
        }
      />
    </section>
  );
}

export function SettingsScreen() {
  const router = useRouter();
  const toast = useToast();
  const [form, setForm] = useState<Form | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      getMe().then(
        (me) => (isOnboarded(me.profile) ? setForm(fromProfile(me.profile)) : router.replace("/onboarding")),
        (err: unknown) => {
          if (err instanceof ApiRequestError && err.code === "UNAUTHORIZED") router.replace("/login");
          else setFailed(true);
        },
      ),
    [router],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const set = (patch: Partial<Form>) => setForm((f) => (f ? { ...f, ...patch } : f));

  async function save() {
    if (!form) return;
    const name = form.name.trim();
    if (name && !PreferredNameSchema.safeParse(name).success) {
      setNameError("Chỉ dùng chữ cái và khoảng trắng.");
      return;
    }
    setNameError(null);
    setSaving(true);
    try {
      // Trường để trống gửi null để xóa giá trị cũ (AC-PERSONAL-01).
      const me = await updateProfile({
        examTrack: form.track,
        ...(form.level ? { level: form.level } : {}),
        preferredName: name || null,
        cityKey: form.city ? CityKeySchema.parse(form.city) : null,
        occupationKey: form.occupation ? OccupationKeySchema.parse(form.occupation) : null,
        hobbyKeys: form.hobbies.map((k) => HobbyKeySchema.parse(k)),
      });
      setForm(fromProfile(me.profile));
      toast("Đã lưu thiết lập.", "success");
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === "UNAUTHORIZED") return router.replace("/login");
      toast("Chưa lưu được. Kiểm tra mạng rồi thử lại.", "error");
    } finally {
      setSaving(false);
    }
  }

  const full = (form?.hobbies.length ?? 0) >= MAX_HOBBIES;

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-reading flex-col gap-6 px-4 py-4">
      <header>
        <Link href="/home" className={buttonClass({ variant: "ghost", size: "s" })}>
          <ArrowLeftIcon className="size-5" />
          Trang chủ
        </Link>
      </header>

      <main className="flex flex-col gap-6 pb-24">
        <h1 className="type-h1 text-heading">Thiết lập</h1>

        {failed && (
          <Banner tone="error" title="Chưa tải được thiết lập" action={<Button variant="outline" size="s" onClick={() => { setFailed(false); void load(); }}>Thử lại</Button>}>
            Kiểm tra mạng rồi thử lại.
          </Banner>
        )}

        {!form && !failed && (
          <div aria-busy="true" aria-label="Đang tải thiết lập" className="flex flex-col gap-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-16 w-full" />
            ))}
          </div>
        )}

        {form && (
          <>
            <section aria-labelledby="track-title" className="flex flex-col gap-3">
              <h2 id="track-title" className="type-title text-heading">
                Lộ trình
              </h2>
              <SegmentedControl legend="Lộ trình" name="track" options={TRACKS} value={form.track} onChange={(track) => set({ track })} fullWidth />
              <p className="type-caption text-fg-secondary">Đổi lộ trình chỉ đổi đề gợi ý. Lịch ôn của lộ trình cũ vẫn giữ nguyên.</p>
              <SegmentedControl legend="Mức nội dung" name="level" options={LEVELS} value={form.level || undefined} onChange={(level) => set({ level })} fullWidth />
            </section>

            <section aria-labelledby="personal-title" className="flex flex-col gap-4">
              <div className="flex flex-col gap-1">
                <h2 id="personal-title" className="type-title text-heading">
                  Bài mẫu nói về bạn
                </h2>
                <p className="type-caption text-fg-secondary">Không bắt buộc. Để trống thì bài mẫu dùng thông tin mặc định của đề.</p>
              </div>
              <TextField
                label="Tên gọi"
                hint="Chỉ chữ cái và khoảng trắng."
                value={form.name}
                maxLength={PREFERRED_NAME_MAX}
                error={nameError}
                autoComplete="given-name"
                onChange={(e) => set({ name: e.target.value })}
              />
              <SelectField label="Thành phố" value={form.city} onChange={(e) => set({ city: e.target.value })}>
                <option value="">Không chọn</option>
                {CITY_PRESETS.map((c) => (
                  <option key={c.key} value={c.key}>
                    {c.label}
                  </option>
                ))}
              </SelectField>
              <SelectField label="Nghề hoặc ngành học" value={form.occupation} onChange={(e) => set({ occupation: e.target.value })}>
                <option value="">Không chọn</option>
                {OCCUPATION_PRESETS.map((o) => (
                  <option key={o.key} value={o.key}>
                    {o.label}
                  </option>
                ))}
              </SelectField>
              <fieldset className="flex flex-col gap-1">
                <legend className="type-label mb-1 text-fg">Sở thích (tối đa {MAX_HOBBIES})</legend>
                {HOBBY_PRESETS.map((h) => {
                  const on = form.hobbies.includes(h.key);
                  return (
                    <Checkbox
                      key={h.key}
                      label={h.label}
                      checked={on}
                      disabled={!on && full}
                      onChange={(e) => set({ hobbies: e.target.checked ? [...form.hobbies, h.key] : form.hobbies.filter((k) => k !== h.key) })}
                    />
                  );
                })}
              </fieldset>
            </section>

            <VoiceDataSection />
          </>
        )}
      </main>

      {form && (
        <div className="sticky bottom-0 -mx-4 border-t border-line bg-surface px-4 py-3">
          <Button variant="primary" size="l" fullWidth loading={saving} onClick={() => void save()}>
            {saving ? "Đang lưu…" : "Lưu thiết lập"}
          </Button>
        </div>
      )}
    </div>
  );
}
