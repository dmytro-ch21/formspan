package account

import (
	"os"
	"testing"

	"github.com/dmytro-ch21/vola/backend/internal/platform/testdb"
)

// One database-scoped lock per test binary: see internal/platform/testdb (#454).
func TestMain(m *testing.M) { os.Exit(testdb.Main(m)) }

func TestTheFixtureLockIsHeldForThisBinary(t *testing.T) { testdb.AssertHeld(t) }
