package account

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"log/slog"
	"time"
)

// Identity removes the athlete's sign-in. A missing identity is success.
type Identity interface {
	Delete(ctx context.Context, userID string) error
}

// Worker carries out deletions whose grace has run out.
type Worker struct {
	repo         Repository
	identity     Identity // nil when no provider key is configured
	deleteObject DeleteObject
	logger       *slog.Logger
}

func NewWorker(repo Repository, identity Identity, deleteObject DeleteObject, logger *slog.Logger) *Worker {
	return &Worker{repo: repo, identity: identity, deleteObject: deleteObject, logger: logger}
}

// Run does a pass now and then every interval until ctx ends.
func (w *Worker) Run(ctx context.Context, every time.Duration) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		w.RunOnce(ctx)
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}

// RunOnce erases each due account, then removes its sign-in. While the sign-in
// survives the request is kept and the erase repeated, so anything another
// device uploaded in the meantime goes too.
func (w *Worker) RunOnce(ctx context.Context) {
	ids, err := w.repo.Due(ctx, 100)
	if err != nil {
		w.logger.Error("account: deletion pass", "err", err)
		return
	}
	for _, id := range ids {
		sum := sha256.Sum256([]byte(id))
		log := w.logger.With("account", hex.EncodeToString(sum[:6]))
		if err := w.repo.Erase(ctx, id, w.deleteObject); err != nil {
			if !errors.Is(err, ErrNotDue) {
				log.Error("account: erase failed, will retry", "err", err)
			}
			continue
		}
		if w.identity == nil {
			log.Error("account: data erased but the sign-in remains: CLERK_SECRET_KEY is not set")
			continue
		}
		if err := w.identity.Delete(ctx, id); err != nil {
			log.Error("account: data erased but removing the sign-in failed, will retry", "err", err)
			continue
		}
		if err := w.repo.Forget(ctx, id); err != nil {
			log.Error("account: could not close the request", "err", err)
			continue
		}
		log.Info("account: deleted")
	}
}
