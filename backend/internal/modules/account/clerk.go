package account

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"time"
)

const clerkAPI = "https://api.clerk.com"

// Clerk removes users through Clerk's Backend API.
//
// Path and authentication are from Clerk's docs (reference/backend/user/
// delete-user, read 2026-12-30). NOT yet verified against the live service.
// Only 200 counts: a key belonging to another Clerk instance would answer "no
// such user" for everyone, and treating that as done would close every request
// with the sign-in still there.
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
		return errors.New("account: clerk: could not build the request")
	}
	req.Header.Set("Authorization", "Bearer "+c.secretKey)
	res, err := c.client.Do(req)
	if err != nil {
		// The URL carries the user id and must not reach the log.
		var withURL *url.Error
		if errors.As(err, &withURL) {
			err = withURL.Err
		}
		return fmt.Errorf("account: clerk: %w", err)
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusOK:
		return nil
	case http.StatusNotFound:
		return errors.New("account: clerk: no such user; check CLERK_SECRET_KEY belongs to the same instance as CLERK_ISSUER")
	}
	return fmt.Errorf("account: clerk: delete returned %d", res.StatusCode)
}
