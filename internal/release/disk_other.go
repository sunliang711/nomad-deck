//go:build !unix

package release

func diskUsage(string) (free, total uint64) { return 0, 0 }
