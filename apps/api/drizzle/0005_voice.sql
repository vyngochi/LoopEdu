CREATE TABLE "feedback_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"assessment_id" uuid NOT NULL,
	"reviewer_id" uuid NOT NULL,
	"verdicts" jsonb NOT NULL,
	"harmful" boolean DEFAULT false NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "speaking_assessments" ADD COLUMN "question_set_version_id" uuid;--> statement-breakpoint
ALTER TABLE "speaking_assessments" ADD COLUMN "processing_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "feedback_reviews" ADD CONSTRAINT "feedback_reviews_assessment_id_speaking_assessments_id_fk" FOREIGN KEY ("assessment_id") REFERENCES "public"."speaking_assessments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feedback_reviews" ADD CONSTRAINT "feedback_reviews_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "feedback_reviews_assessment_id_idx" ON "feedback_reviews" USING btree ("assessment_id");--> statement-breakpoint
CREATE INDEX "feedback_reviews_reviewer_id_idx" ON "feedback_reviews" USING btree ("reviewer_id");--> statement-breakpoint
ALTER TABLE "speaking_assessments" ADD CONSTRAINT "speaking_assessments_question_set_version_id_question_set_versions_id_fk" FOREIGN KEY ("question_set_version_id") REFERENCES "public"."question_set_versions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "speaking_assessments_user_version_idx" ON "speaking_assessments" USING btree ("user_id","question_set_version_id");--> statement-breakpoint
ALTER TABLE "feedback_reports" ADD CONSTRAINT "feedback_reports_assessment_reporter_unique" UNIQUE("assessment_id","reporter_id");