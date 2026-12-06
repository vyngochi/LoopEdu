import {
  DiagramSchema,
  HistoryListSchema,
  PracticeSessionSchema,
  ProgressSchema,
  QuestionSetDetailSchema,
  QuestionSetListSchema,
  ReviewListSchema,
  ReviewSessionSchema,
  SurveyResultSchema,
  type ExamTrack,
  type SelfRating,
  type Survey,
  type SupportLevel,
} from "@loopedu/shared";
import { authed } from "./auth";

/** Đề người học được mở, theo lộ trình đã chọn. */
export const listQuestionSets = (exam: ExamTrack) => authed("GET", `/question-sets?exam=${exam}`, undefined, QuestionSetListSchema);

/** Mở phiên luyện: máy chủ ghim đúng phiên bản đề và chỉ trả phần hỗ trợ của mức đã chọn. */
export const startPracticeSession = (questionSetId: string, supportLevel: SupportLevel) =>
  authed("POST", "/practice-sessions", { questionSetId, supportLevel }, PracticeSessionSchema);

/** Đề để hiện màn chọn mức hỗ trợ trước khi mở phiên. */
export const getQuestionSet = (id: string) => authed("GET", `/question-sets/${id}`, undefined, QuestionSetDetailSchema);

/** Hoàn thành phiên kèm tự đánh giá. Gọi lại cùng đánh giá thì nhận lại đúng kết quả đã lưu. */
export const completePracticeSession = (id: string, selfRating: SelfRating) =>
  authed("POST", `/practice-sessions/${id}/complete`, { selfRating }, PracticeSessionSchema);

/** Bài ôn đến hạn hoặc quá hạn (theo ngày địa phương của người học), cũ nhất trước. */
export const listDueReviews = (limit: number, offset: number) =>
  authed("GET", `/reviews?status=due&limit=${limit}&offset=${offset}`, undefined, ReviewListSchema);

/** Một lượt ôn, dựng từ đúng phiên bản đề người học đã học. */
export const getReviewSession = (id: string, supportLevel: SupportLevel) =>
  authed("GET", `/review-tasks/${id}?supportLevel=${supportLevel}`, undefined, ReviewSessionSchema);

export const completeReview = (id: string, selfRating: SelfRating, supportLevel: SupportLevel) =>
  authed("POST", `/review-tasks/${id}/complete`, { selfRating, supportLevel }, ReviewSessionSchema);

/** Home: bài ôn đến hạn, bài hôm nay, streak, lượt chấm còn lại và các lần gần đây. */
export const getProgress = () => authed("GET", "/me/progress", undefined, ProgressSchema);

export const listHistory = (limit: number, offset: number) =>
  authed("GET", `/me/history?limit=${limit}&offset=${offset}`, undefined, HistoryListSchema);

/** Nộp khảo sát sau khi nói không có bài mẫu; máy chủ trả bài mẫu để đối chiếu. */
export const submitSurvey = (taskId: string, survey: Survey) =>
  authed("POST", `/review-tasks/${taskId}/survey`, survey, SurveyResultSchema);

/** Sơ đồ chỉ mở được sau khi nói xong; trước đó máy chủ trả CONFLICT. */
export const getPracticeDiagram = (sessionId: string) => authed("GET", `/practice-sessions/${sessionId}/diagram`, undefined, DiagramSchema);
export const getReviewDiagram = (taskId: string) => authed("GET", `/review-tasks/${taskId}/diagram`, undefined, DiagramSchema);
