package api

import (
	"context"
	"net/http"
	"strconv"
	"strings"

	"point-api/internal/services"

	"github.com/labstack/echo/v5"
)

type SettingsHandler struct {
	settingsService  *services.SettingsService
	remarkSupervisor *services.RemarkSupervisor
}

func NewSettingsHandler(settingsService *services.SettingsService, remarkSupervisor *services.RemarkSupervisor) *SettingsHandler {
	return &SettingsHandler{
		settingsService:  settingsService,
		remarkSupervisor: remarkSupervisor,
	}
}

// publicSettingKeys are settings safe to expose to unauthenticated users.
var publicSettingKeys = map[string]bool{
	"blog_title":          true,
	"blog_subtitle":       true,
	"logo_url":            true,
	"author_name":         true,
	"posts_per_page":      true,
	"default_language":    true,
	"default_theme":       true,
	"active_css_theme":    true,
	"show_view_counts":    true,
	"google_analytics_id": true,
	"about_post_id":       true,
	"home_page_post_id":   true,

	// Not read by the public site: the post editor shows the date a blank
	// title would become, and the admin SPA only ever loads this endpoint.
	// A date pattern discloses nothing — post titles are public anyway.
	"default_post_title_format": true,

	"tags_visibility":         true,
	"timeline_mode":           true,
	"enable_backup":           true,
	"immersive_nav_direction": true,
	"exif_visibility":         true,
	"nav_menu_mode":           true,
	"nav_inline_max":          true,
	"nav_more_title":          true,
	// Root-tag dropdown on the site title (public-header plugin); absent = on.
	"show_title_dropdown": true,
	"footer_copyright":    true,
	// Log-in link in the public footer for a signed-out reader; absent = on.
	"show_login_link": true,

	// Post-list cards play video on hover instead of holding the poster frame.
	"enable_video_hover_autoplay": true,

	// Comments (remark42) embed appearance — read by the public widget config.
	"remark_simple_view": true,
	"remark_no_footer":   true,

	// Admin UI preferences — read by the post editor.
	"editor_field_order": true,
	"editor_pinned":      true,
}

// writableSecretKeys are secrets the admin may set through the API.
// Values are routed to blog_secrets and never returned in responses.
var writableSecretKeys = map[string]bool{
	"gemini_api_key":             true,
	"instagram_app_id":           true,
	"instagram_app_secret":       true,
	"instagram_access_token":     true,
	"instagram_user_id":          true,
	"instagram_token_expires_at": true,
	"remark_auth_github_cid":     true,
	"remark_auth_github_csec":    true,
	"remark_auth_google_cid":     true,
	"remark_auth_google_csec":    true,
	"remark_smtp_password":       true,
	"remark_telegram_token":      true,
}

// secretIsSetKeys are secret keys whose presence (but never value) is surfaced to
// the admin UI as "<key>_is_set" booleans on the settings response.
var secretIsSetKeys = []string{
	"gemini_api_key",
	"instagram_app_id",
	"instagram_app_secret",
	"instagram_access_token",
	"instagram_user_id",
	"instagram_token_expires_at",
	"remark_auth_github_cid",
	"remark_auth_github_csec",
	"remark_auth_google_cid",
	"remark_auth_google_csec",
	"remark_smtp_password",
	"remark_telegram_token",
}

// addSecretIsSetFlags annotates the settings map with "<key>_is_set" booleans
// reflecting whether each secret has a stored value, without exposing the value.
func (h *SettingsHandler) addSecretIsSetFlags(ctx context.Context, settings map[string]string) {
	for _, key := range secretIsSetKeys {
		settings[key+"_is_set"] = strconv.FormatBool(h.settingsService.SecretIsSet(ctx, key))
	}
}

// PublicSettings returns the subset of all that a guest may read. Both
// GET /api/settings/public and the HTML bootstrap script (cmd/api
// bootstrapScript, window.__SETTINGS__) ship this subset, so they stay equal.
func PublicSettings(all map[string]string) map[string]string {
	public := make(map[string]string)
	for k, v := range all {
		if publicSettingKeys[k] {
			public[k] = v
		}
	}
	return public
}

func (h *SettingsHandler) GetPublicSettings(c *echo.Context) error {
	all, err := h.settingsService.GetAllSettings(c.Request().Context())
	if err != nil {
		return MapError(err)
	}
	return c.JSON(http.StatusOK, PublicSettings(all))
}

func (h *SettingsHandler) GetSettings(c *echo.Context) error {
	ctx := c.Request().Context()
	all, err := h.settingsService.GetAllSettings(ctx)
	if err != nil {
		return MapError(err)
	}
	h.addSecretIsSetFlags(ctx, all)
	return c.JSON(http.StatusOK, all)
}

func (h *SettingsHandler) GetSettingByKey(c *echo.Context) error {
	ctx := c.Request().Context()
	key := c.Param("key")
	value, err := h.settingsService.GetSetting(ctx, key, "")
	if err != nil {
		return echo.NewHTTPError(http.StatusNotFound, "setting not found")
	}
	return c.JSON(http.StatusOK, map[string]string{"key": key, "value": value})
}

func (h *SettingsHandler) UpdateSettings(c *echo.Context) error {
	ctx := c.Request().Context()
	var updates map[string]string
	if err := c.Bind(&updates); err != nil {
		return echo.NewHTTPError(http.StatusBadRequest, "invalid request")
	}

	remarkChanged := false

	for key, value := range updates {
		if strings.HasPrefix(key, "remark_") {
			remarkChanged = true
		}
		if writableSecretKeys[key] {
			// Secret values are never echoed back to the client (only
			// "<key>_is_set"), so their form fields render empty. An empty
			// submission means "unchanged", not "clear" — otherwise every
			// save of a panel containing an untouched secret would wipe it.
			if value == "" {
				continue
			}
			if err := h.settingsService.SetSecret(ctx, key, value); err != nil {
				return MapError(err)
			}
			continue
		}
		if err := h.settingsService.SetSetting(ctx, key, value, "string"); err != nil {
			return MapError(err)
		}
	}

	if remarkChanged && h.remarkSupervisor != nil {
		go h.remarkSupervisor.Restart()
	}

	all, err := h.settingsService.GetAllSettings(ctx)
	if err != nil {
		return MapError(err)
	}
	h.addSecretIsSetFlags(ctx, all)
	return c.JSON(http.StatusOK, all)
}
