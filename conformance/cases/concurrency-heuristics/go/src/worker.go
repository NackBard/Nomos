package conc

import "context"

var SharedCounter int

func FireAndForget() {
	go func() {
		SharedCounter++
	}()
}

func Coordinated(ctx context.Context, done chan struct{}) {
	go func() {
		select {
		case <-ctx.Done():
		case done <- struct{}{}:
		}
	}()
}
