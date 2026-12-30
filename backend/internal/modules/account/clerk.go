package account

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"time"
)

const clerkAPI = "https://api.clerk.com"

// Clerk removes users through Clerk's Backend API.
//
// Path and authentication are from Clerk's docs (reference/backend/user/
// delete-user, read 2026-12-30). NOT yet verified against the live service,
// and the docs do not list status codes: 404 for an unknown user is assumed.
// Any other answer is retried, so a wrong guess keeps the request open rather
// than losing it.
type Clerk struct {
	secretKey string
	baseURL   string
	client    *http.Client
}

// NewClerk returns nil when no key is configured, which the worker reports.
func NewClerk(secretKey string) Identity {
	if secretKey == "" {
		return nil
	}
	return &Clerk{secretKey: secretKey, baseURL: clerkAPI, client: &http.Client{Timeout: 15 * time.Second}}
}

func (c *Clerk) Delete(ctx context.Context, userID string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, c.baseURL+"/v1/users/"+url.PathEscape(userID), nil)
	if err != nil {
		return fmt.Errorf("account: clerk: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+c.secretKey)
	res, err := c.client.Do(req)
	if err != nil {
		return fmt.Errorf("account: clerk: %w", err)
	}
	defer res.Body.Close()
	// 404: already gone, which is what was asked for.
	if res.StatusCode == http.StatusOK || res.StatusCode == http.StatusNotFound {
		return nil
	}
	return fmt.Errorf("account: clerk: delete returned %d", res.StatusCode)
}
