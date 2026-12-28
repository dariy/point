//go:build !unit

package services

import (
	"context"
	"slices"
	"testing"
)

func TestSMTPSettingsEnv(t *testing.T) {
	repo := setupTestDB(t)
	defer func() { _ = repo.Close() }()
	settings := NewSettingsService(repo)
	s := NewRemarkSupervisor(settings, repo)
	ctx := context.Background()

	set := func(key, value string) {
		t.Helper()
		if err := settings.SetSetting(ctx, key, value, "string"); err != nil {
			t.Fatalf("SetSetting(%s): %v", key, err)
		}
	}
	set("remark_smtp_username", "postmaster@example.com")
	if err := settings.SetSecret(ctx, "remark_smtp_password", "secret"); err != nil {
		t.Fatalf("SetSecret: %v", err)
	}

	want := []string{
		"SMTP_HOST=smtp.example.com",
		"SMTP_PORT=587",
		"SMTP_USERNAME=postmaster@example.com",
		"SMTP_PASSWORD=secret",
		"SMTP_TLS=true",
		"AUTH_EMAIL_FROM=postmaster@example.com", // falls back to username
	}
	if got := s.smtpSettingsEnv(ctx, "smtp.example.com"); !slices.Equal(got, want) {
		t.Errorf("defaults:\n got %v\nwant %v", got, want)
	}

	set("remark_email_from", "blog@example.com")
	if got := s.smtpSettingsEnv(ctx, "smtp.example.com"); !slices.Contains(got, "AUTH_EMAIL_FROM=blog@example.com") {
		t.Errorf("remark_email_from should win over username, got %v", got)
	}
}
