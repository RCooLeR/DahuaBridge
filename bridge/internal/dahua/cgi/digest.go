package cgi

import (
	"crypto/md5"
	"crypto/sha256"
	"encoding/hex"
	"strings"
)

func digestAlgorithm(challenge map[string]string) string {
	algorithm := strings.ToUpper(challenge["algorithm"])
	if algorithm == "" {
		return "MD5"
	}
	return algorithm
}

func digestHasher(algorithm string) func(string) string {
	switch strings.TrimSuffix(algorithm, "-SESS") {
	case "MD5":
		return func(value string) string {
			sum := md5.Sum([]byte(value))
			return hex.EncodeToString(sum[:])
		}
	case "SHA-256":
		return func(value string) string {
			sum := sha256.Sum256([]byte(value))
			return hex.EncodeToString(sum[:])
		}
	default:
		return nil
	}
}

func quoteDigest(value string) string {
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(value) + `"`
}

// splitDigestFields preserves commas inside quoted realm and qop values.
func splitDigestFields(header string) []string {
	var fields []string
	start := 0
	quoted, escaped := false, false
	for index, char := range header {
		if escaped {
			escaped = false
			continue
		}
		if quoted && char == '\\' {
			escaped = true
		} else if char == '"' {
			quoted = !quoted
		} else if char == ',' && !quoted {
			fields = append(fields, strings.TrimSpace(header[start:index]))
			start = index + 1
		}
	}
	return append(fields, strings.TrimSpace(header[start:]))
}

func parseDigestChallenges(headers []string) []map[string]string {
	var challenges []map[string]string
	for _, header := range headers {
		var current map[string]string
		for _, field := range splitDigestFields(header) {
			if scheme, rest, ok := strings.Cut(field, " "); ok &&
				(strings.EqualFold(scheme, "digest") || strings.EqualFold(scheme, "basic") || strings.EqualFold(scheme, "bearer")) {
				current = nil
				if strings.EqualFold(scheme, "digest") {
					current = make(map[string]string)
					challenges = append(challenges, current)
				}
				field = strings.TrimSpace(rest)
			}
			if current == nil {
				continue
			}
			key, value, ok := strings.Cut(field, "=")
			if !ok {
				continue
			}
			value = strings.TrimSpace(value)
			if strings.HasPrefix(value, `"`) && strings.HasSuffix(value, `"`) && len(value) >= 2 {
				value = value[1 : len(value)-1]
				var decoded strings.Builder
				escaped := false
				for _, char := range value {
					if escaped {
						decoded.WriteRune(char)
						escaped = false
					} else if char == '\\' {
						escaped = true
					} else {
						decoded.WriteRune(char)
					}
				}
				value = decoded.String()
			}
			current[strings.ToLower(strings.TrimSpace(key))] = value
		}
	}
	return challenges
}

func parseDigestChallenge(header string) map[string]string {
	challenges := parseDigestChallenges([]string{header})
	if len(challenges) == 0 {
		return nil
	}
	return challenges[0]
}

func selectDigestChallenge(challenges []map[string]string, tried map[string]bool, preferred string) map[string]string {
	var selected map[string]string
	bestRank := 3
	for _, challenge := range challenges {
		algorithm := digestAlgorithm(challenge)
		if tried[algorithm] || digestHasher(algorithm) == nil || challenge["nonce"] == "" ||
			(challenge["qop"] != "" && pickQOP(challenge["qop"]) == "") {
			continue
		}
		rank := 2
		if algorithm == preferred {
			rank = 0
		} else if strings.HasPrefix(algorithm, "MD5") {
			// Older VTO firmware advertises SHA-256 but only verifies MD5.
			rank = 1
		}
		if rank < bestRank {
			selected, bestRank = challenge, rank
		}
	}
	return selected
}
