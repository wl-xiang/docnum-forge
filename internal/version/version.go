package version

import "runtime"

var (
	Version   = "1.0.0"
	Commit    = "dev"
	BuildTime = "unknown"
)

func Info() map[string]string {
	return map[string]string{
		"version":   Version,
		"commit":    Commit,
		"buildTime": BuildTime,
		"goVersion": runtime.Version(),
		"os":        runtime.GOOS,
		"arch":      runtime.GOARCH,
	}
}
