// Exercise the committed release bundle with the same MoeJS/Web APIs as MB desktop.
package main

import (
	"encoding/json"
	"fmt"
	"os"

	"github.com/MoeForge/moejs"
	"github.com/MoeForge/moejs/eventloop"
	"github.com/MoeForge/moejs/webapi"
)

func must(e error) {
	if e != nil {
		panic(e)
	}
}
func main() {
	b, e := os.ReadFile(os.Args[1])
	must(e)
	scenario, e := os.ReadFile(os.Args[2])
	must(e)
	rt := moejs.NewRuntime(moejs.Options{MemoryLimit: 256 << 20})
	loop, e := eventloop.New(rt, eventloop.Options{})
	must(e)
	api, e := webapi.Install(loop, webapi.Options{})
	must(e)
	defer api.Close()
	setup, e := moejs.CompileScript("host-fixture.js", string(scenario))
	must(e)
	must(loop.Run(func(rt *moejs.Runtime) error { _, e := rt.RunScript(setup); return e }))
	mod, e := moejs.Compile("plugin.js", string(b))
	must(e)
	must(loop.Run(func(rt *moejs.Runtime) error { return rt.Load(mod) }))
	for _, tc := range []struct{ name, args string }{{"browse", `{"page":"recommended"}`}, {"browse", `{"page":"scene-modes"}`}, {"home", `{}`}, {"stations", `{}`}, {"stationNext", `{"id":"recommendations"}`}, {"stationNext", `{"id":"preference:familiar"}`}, {"stationNext", `{"id":"preference:fresh"}`}, {"stationNext", `{"id":"scene:3"}`}} {
		var args map[string]any
		must(json.Unmarshal([]byte(tc.args), &args))
		var p moejs.Value
		must(loop.Run(func(rt *moejs.Runtime) error {
			fn, ok := rt.Export(tc.name)
			if !ok {
				return fmt.Errorf("missing %s", tc.name)
			}
			v, e := rt.FromGo(args)
			if e != nil {
				return e
			}
			p, e = rt.CallFunction(fn, moejs.Undefined(), v)
			return e
		}))
		state, v, ok := moejs.PromiseResult(p)
		if ok {
			if state != moejs.PromiseFulfilled {
				panic(tc.name + ": " + v.String())
			}
		} else {
			v = p
		}
		must(rt.SetGlobal("actual", v))
		checks := map[string]string{
			"home":        `if(actual.sections.length!==2||actual.sections[0].stations||actual.sections[1].stations.length!==3)throw Error('home preview separation');`,
			"browse":      `if(!actual.sections.length)throw Error('missing sections');if(actual.title==='探索更多新模式'&&(!actual.sections[0].links[0].imageUrl||!actual.sections[0].morePage))throw Error('discovery');if(actual.title==='听歌模式'&&actual.sections[0].stations.length!==45)throw Error('modes');`,
			"stations":    `if(actual.length!==3||!actual.every(s=>s.imageUrl))throw Error('recommendation covers');`,
			"stationNext": `{const id=JSON.parse(` + fmt.Sprintf("%q", tc.args) + `).id;const expected={'recommendations':'1','preference:familiar':'2','preference:fresh':'3','scene:3':'4'}[id];if(actual[0].id!==expected)throw Error('incorrect mode batch');}`,
		}
		check, e := moejs.CompileScript("assert.js", checks[tc.name])
		must(e)
		_, e = rt.RunScript(check)
		must(e)
	}
	fmt.Println("PASS desktop MoeJS: PC device contract/home separation/three distinct recommendations/scene selection/preview reuse")
}
