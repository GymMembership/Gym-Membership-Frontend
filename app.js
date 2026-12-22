    const API_BASE_URL = 'http://localhost:3000/api';
    // Set to false to use the Node.js + Express API.
    const USE_MOCK_AUTH = true;

    (() => {
      "use strict";
      const STORAGE_KEY = "gymcare-member-state-v1";
      const today = new Date();
      const dateKey = (date) => `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,"0")}-${String(date.getDate()).padStart(2,"0")}`;
      const addDays = (date, n) => { const result = new Date(date); result.setDate(result.getDate()+n); return result; };
      const defaultState = () => ({
        authenticated: false, role: null,
        member: { name: "Alex Morgan", email: "alex.morgan@example.com", phone: "+855 12 345 678", birthday: "", avatar: "" },
        expiry: dateKey(addDays(today, 62)), membershipStatus: "active",
        notifications: [
          { id:"welcome", title:"Welcome to GymCare!", body:"Your member journey starts now. Explore your dashboard and book your first class.", time:"Today · 9:00 AM", unread:true },
          { id:"class-reminder", title:"Class reminder", body:"Your Strength & Conditioning session is coming up. See you in Studio A!", time:"Yesterday · 4:30 PM", unread:true },
          { id:"membership", title:"Membership active", body:"Your Performance Plus membership is active. Enjoy unlimited classes and full gym access.", time:"Dec 12 · 10:15 AM", unread:true },
          { id:"new-yoga", title:"New class added", body:"We added an extra Sunrise Flow session to this week's schedule.", time:"Dec 10 · 2:00 PM", unread:false }
        ],
        bookings: [], trainerNotes: {}, payments: [
          { id:"GP-10482", date:"Dec 01, 2026", method:"KHQR", amount:"$49.00", status:"Paid" },
          { id:"GP-09734", date:"Nov 01, 2026", method:"Card", amount:"$49.00", status:"Paid" },
          { id:"GP-08921", date:"Oct 18, 2026", method:"Gym Desk", amount:"$49.00", status:"Paid" }
        ],
        settings: { classReminders:true, membershipUpdates:true, gymNews:false },
        adminWorkspace: null,
        attendance: 12
      });
      let state;
      try {
        const stored = localStorage.getItem(STORAGE_KEY);
        state = stored ? { ...defaultState(), ...JSON.parse(stored) } : defaultState();
      } catch (error) {
        state = defaultState();
        console.error("GymCare could not load saved member data.", error);
      }
      state.bookings = (Array.isArray(state.bookings) ? state.bookings : []).map(booking => ({
        ...booking,
        id: booking.id || `member-booking:${booking.classId}:${booking.date}`,
        memberId: booking.memberId || "current-member",
        memberName: booking.memberName || state.member.name || "GymCare Member",
        status: booking.status === "checked-in" ? "checked-in" : "booked"
      }));
      state.trainerNotes = state.trainerNotes && typeof state.trainerNotes === "object" && !Array.isArray(state.trainerNotes)
        ? state.trainerNotes
        : {};
      // A saved browser state is not proof of an authenticated session.
      state.authenticated = false;
      state.role = null;
      let authToken = "";
      let currentUser = null;
      let adminDialogTrigger = null;
      let adminRefreshTimer = 0;
      let adminWorkspaceRestored = false;
      let selectedTrainerClassId = "";
      let selectedTrainerDayOffset = 0;
      let selectedTrainerDate = dateKey(today);
      let trainerUiState = null;
      let activeTrainerFilter = "all";
      const sharedState = {
        trainerClasses: [],
        trainerRosters: {},
        adminDashboard: null,
        adminMembers: null,
        adminClasses: null,
        adminPlans: null,
        adminStaff: null,
        adminReport: null
      };
      const persist = () => {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
        catch (error) { console.error("GymCare could not save member data.", error); toast("Could not save your changes. Check available browser storage."); }
      };
      const $ = (selector, root=document) => root.querySelector(selector);
      const $$ = (selector, root=document) => [...root.querySelectorAll(selector)];
      const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, char => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[char]));
      let toastTimer;
      function toast(message) {
        const element = $("#toast"); element.textContent = message; element.classList.add("show");
        clearTimeout(toastTimer); toastTimer = setTimeout(() => element.classList.remove("show"), 2800);
      }
      const initials = (name) => String(name || "Member").trim().split(/\s+/).slice(0,2).map(part => part[0] || "").join("").toUpperCase();
      const formatDate = (date, options={month:"short",day:"numeric",year:"numeric"}) => new Intl.DateTimeFormat("en-US", options).format(date);
      function daysRemaining() { return Math.max(0, Math.ceil((new Date(`${state.expiry}T23:59:59`) - new Date()) / 86400000)); }
      function effectiveMembershipStatus() {
        const status=String(state.membershipStatus||"active").toLowerCase();
        return daysRemaining()===0&&status==="active"?"expired":status;
      }
      const membershipStatusLabel = (status) => status.replace(/[_-]/g," ").replace(/\b\w/g,char=>char.toUpperCase());
      function qrMarkup(count) { return Array.from({length:count}, (_,i) => `<i aria-hidden="true"></i>`).join(""); }

      const classCatalog = [
        { id:"strength", name:"Strength & Conditioning", type:"strength", time:"6:30 PM", duration:"50 min", coach:"Jamie", studio:"Studio A", seats:8, capacity:18, description:"Build strength and move with confidence in this full-body session." },
        { id:"yoga", name:"Sunrise Flow Yoga", type:"yoga", time:"7:00 AM", duration:"45 min", coach:"Maya", studio:"Mindful Studio", seats:5, capacity:16, description:"A grounding flow to stretch, breathe and start your day." },
        { id:"cycle", name:"Power Cycle", type:"cycle", time:"12:15 PM", duration:"45 min", coach:"Dara", studio:"Cycle Room", seats:4, capacity:20, description:"Ride to the rhythm in this energizing indoor cycling class." },
        { id:"hiit", name:"HIIT Express", type:"hiit", time:"5:30 PM", duration:"30 min", coach:"Chris", studio:"Studio B", seats:2, capacity:14, description:"Short, focused intervals for a high-energy workout." },
        { id:"yoga-evening", name:"Evening Restore", type:"yoga", time:"6:00 PM", duration:"50 min", coach:"Maya", studio:"Mindful Studio", seats:7, capacity:16, description:"Gentle mobility and restorative poses to wind down." },
        { id:"strength-am", name:"Functional Strength", type:"strength", time:"8:00 AM", duration:"45 min", coach:"Jamie", studio:"Studio A", seats:6, capacity:18, description:"Move better with practical strength and balance training." }
      ];
      function getAdminClasses() {
        if(!Array.isArray(sharedState.adminClasses)) {
          const trainerNames={Jamie:"Jamie Lee",Maya:"Maya Chen",Dara:"Dara Sok",Chris:"Chris Park"};
          sharedState.adminClasses=classCatalog.map(cls=>({
            id:cls.id,name:cls.name,trainer:trainerNames[cls.coach]||cls.coach,
            date:dateKey(today),time:cls.time,studio:cls.studio,capacity:cls.capacity,type:cls.type,status:"Scheduled"
          }));
        }
        return sharedState.adminClasses;
      }
      function getAdminMembers() {
        if(!Array.isArray(sharedState.adminMembers)) {
          sharedState.adminMembers=[
            {id:"current-member",name:state.member.name,email:state.member.email,status:state.membershipStatus,plan:"Performance Plus",expires:state.expiry},
            {id:"member-1002",name:"Riley Chen",email:"riley.chen@example.com",status:"active",plan:"Essential",expires:dateKey(addDays(today,8))},
            {id:"member-1003",name:"Sam Dara",email:"sam.dara@example.com",status:"expired",plan:"Performance Plus",expires:dateKey(addDays(today,-4))},
            {id:"member-1004",name:"Nina Patel",email:"nina.patel@example.com",status:"active",plan:"Elite Annual",expires:dateKey(addDays(today,18))},
            {id:"member-1005",name:"Jordan Lee",email:"jordan.lee@example.com",status:"active",plan:"Essential",expires:dateKey(addDays(today,74))},
            {id:"member-1006",name:"Mina Sok",email:"mina.sok@example.com",status:"expired",plan:"Essential",expires:dateKey(addDays(today,-12))}
          ];
        }
        const currentMember=sharedState.adminMembers.find(member=>member.id==="current-member");
        if(currentMember) Object.assign(currentMember,{name:state.member.name,email:state.member.email,status:state.membershipStatus,expires:state.expiry});
        return sharedState.adminMembers;
      }
      function getAdminPlans() {
        if(!Array.isArray(sharedState.adminPlans)) {
          sharedState.adminPlans=[
            {id:"unlimited-studio",name:"Unlimited Studio Pass",price:149,billingPeriod:"30 Days · Recurring",description:"Unlimited HIIT, Strength, Yoga, and Cycling classes plus open gym floor access.",active:true,subscribers:0},
            {id:"strength-quarterly",name:"Strength Pro Quarterly",price:390,billingPeriod:"90 Days · Recurring",description:"Full access to Strength Floor, Olympic lifting platforms, and 2 assessments.",active:true,subscribers:0},
            {id:"open-gym-monthly",name:"Open Gym Monthly",price:79,billingPeriod:"30 Days · Recurring",description:"Unlimited open gym floor and cardio zone access during all operating hours.",active:true,subscribers:0},
            {id:"ten-class-pack",name:"10-Class Pack",price:180,billingPeriod:"6 Months · 10 Sessions",description:"Flexible 10-session pass valid across Studio A, Studio B, and Cycling Lab.",active:true,subscribers:0},
            {id:"twenty-class-pack",name:"20-Class Pack",price:320,billingPeriod:"9 Months · 20 Sessions",description:"Best value session pack for regular studio attendees.",active:true,subscribers:0},
            {id:"weekend-warrior",name:"Weekend Warrior Pass",price:59,billingPeriod:"30 Days · Fri-Sun",description:"Access to all Friday evening through Sunday studio sessions.",active:false,subscribers:0}
          ];
        }
        return sharedState.adminPlans;
      }
      function getAdminStaff() {
        const legacyMockStaffRecords=[
          {id:"staff-jamie",name:"Jamie Lee"},
          {id:"staff-maya",name:"Maya Chen"},
          {id:"staff-dara",name:"Dara Sok"},
          {id:"staff-chris",name:"Chris Park"}
        ];
        const legacyMockStaff=Array.isArray(sharedState.adminStaff)
          &&sharedState.adminStaff.length===legacyMockStaffRecords.length
          &&legacyMockStaffRecords.every(expected=>sharedState.adminStaff.some(person=>person.id===expected.id&&person.name===expected.name));
        if(!Array.isArray(sharedState.adminStaff)||(USE_MOCK_AUTH&&legacyMockStaff)) {
          sharedState.adminStaff=[
            {id:"staff-mv",name:"Morgan Vale",initials:"MV",specialty:"Strength & Conditioning",legacyTrainerNames:["Jamie Lee"]},
            {id:"staff-er",name:"Elena Reed",initials:"ER",specialty:"Yoga & Mobility",legacyTrainerNames:["Maya Chen"]},
            {id:"staff-pn",name:"Priya Nair",initials:"PN",specialty:"Indoor Cycling",legacyTrainerNames:["Dara Sok"]},
            {id:"staff-db",name:"Daniel Brooks",initials:"DB",specialty:"HIIT & Conditioning",legacyTrainerNames:["Chris Park"]},
            {id:"staff-kl",name:"Kara Liu",initials:"KL",specialty:"Pilates & Mobility"},
            {id:"staff-ar",name:"Alex Rivera",initials:"AR",specialty:"Functional Training"}
          ];
        }
        return sharedState.adminStaff;
      }
      function buildMockTrainerClasses(date=dateKey(today)) {
        const trainerName=currentUser?.name||"Jamie Lee";
        return getAdminClasses().filter(cls=>cls.trainer===trainerName&&cls.date===date).map(cls=>{
          const bookings=state.bookings.filter(booking=>booking.classId===cls.id&&booking.date===date);
          return {
            id:cls.id,name:cls.name,time:cls.time,studio:cls.studio,capacity:cls.capacity,
            booked:bookings.length,checkedIn:bookings.filter(booking=>booking.status==="checked-in").length
          };
        });
      }
      const sampleSchedule = {};
      function ensureMonthSchedule(year, month) {
        const count = new Date(year, month+1, 0).getDate();
        for (let day=1; day<=count; day++) {
          const date = new Date(year, month, day);
          const typeByWeekday = { 1:"strength", 3:"yoga", 5:"cycle", 6:"hiit" };
          if (typeByWeekday[date.getDay()]) sampleSchedule[dateKey(date)] = [typeByWeekday[date.getDay()]];
        }
        if (year === today.getFullYear() && month === today.getMonth()) sampleSchedule[dateKey(today)] = ["strength", "yoga-evening"];
      }
      ensureMonthSchedule(today.getFullYear(), today.getMonth());
      function classesOverlap(first, second) {
        const toMinutes = (time) => {
          const match = time.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
          if (!match) return NaN;
          return (Number(match[1]) % 12 + (match[3].toUpperCase() === "PM" ? 12 : 0)) * 60 + Number(match[2]);
        };
        const startA = toMinutes(first.time), startB = toMinutes(second.time);
        const endA = startA + Number.parseInt(first.duration, 10), endB = startB + Number.parseInt(second.duration, 10);
        return Number.isFinite(startA) && Number.isFinite(startB) && startA < endB && startB < endA;
      }
      let calendarDate = new Date(today.getFullYear(), today.getMonth(), 1);
      let selectedDate = dateKey(today);
      let selectedDuration = 3, selectedMethod = "KHQR";

      function showAuth(message="") {
        $("#authView").classList.remove("hidden");
        $("#appView").classList.add("hidden");
        $("#trainerView").classList.add("hidden");
        $("#adminView").classList.add("hidden");
        $("#trainerClassCount").textContent="0";
        $("#trainerBookedCount").textContent="0";
        $("#trainerCheckedInCount").textContent="0";
        $("#trainerClassMessage").textContent="";
        $("#trainerClasses").textContent="";
        $("#trainerRosterMessage").textContent="Choose a class to view its roster.";
        $("#trainerRoster").textContent="";
        renderTrainerNote("");
        sharedState.trainerClasses=[];
        sharedState.trainerRosters={};
        selectedTrainerClassId="";
        selectedTrainerDayOffset=0;
        selectedTrainerDate=dateKey(today);
        renderTrainerDateSelection();
        renderTrainerNote("");
        $("#adminMessage").textContent="";
        $("#adminKpis").textContent="";
        $("#adminTodayEvents").textContent="";
        $("#adminDashboardSubscriptions").textContent="";
        $("#adminClassesList").textContent="";
        $("#adminSubscriptionsList").textContent="";
        $("#adminClientsList").textContent="";
        $("#adminStaffList").textContent="";
        $("#adminPlansList").textContent="";
        $("#adminTrendChart").textContent="";
        $("#adminReportChart").textContent="";
        $("#adminReportKpis").textContent="";
        $("#adminAttendanceCategories").textContent="";
        $("#adminRenewalLegend").textContent="";
        $("#adminMembersDonut").textContent="";
        $("#adminMembersLegend").textContent="";
        $("#adminMembersTotal").textContent="0";
        $("#adminDialogRoot").textContent="";
        document.body.classList.remove("admin-report-print-active");
        adminDialogTrigger=null;
        if(adminRefreshTimer) clearTimeout(adminRefreshTimer);
        $("#adminRefreshLabel").textContent="Refresh";
        $("#adminRefresh").classList.remove("is-refreshing","is-refreshed","is-refresh-error");
        $("#adminRefresh").setAttribute("aria-busy","false");
        $("#adminRefresh").disabled=false;
        $("#adminSubscriptionSearch").value="";
        $("#adminSubscriptionsSearch").value="";
        $("#adminSectionTitle").textContent="Dashboard";
        $("#adminUserName").textContent="GymCare Admin";
        document.body.dataset.view = "login";
        $("#authMessage").textContent = message;
      }
      function memberStatusCategory(member) {
        const status=String(member.status||member.membershipStatus||"active").toLowerCase();
        const expiry=String(member.expires||member.expiry||member.expiryDate||"");
        if(status!=="active"||!expiry||expiry<dateKey(today)) return "expired";
        const days=Math.ceil((new Date(`${expiry}T23:59:59`)-new Date())/86400000);
        return Number.isFinite(days)&&days<=30?"expiring":"active";
      }
      function mockAdminDashboard() {
        const members=getAdminMembers(), classes=getAdminClasses();
        const month=today.getMonth(),year=today.getFullYear();
        const paidRevenue=state.payments.filter(payment=>{
          const date=new Date(payment.date);
          return String(payment.status).toLowerCase()==="paid"&&!Number.isNaN(date.getTime())&&date.getMonth()===month&&date.getFullYear()===year;
        }).reduce((total,payment)=>total+Number(String(payment.amount).replace(/[^0-9.]/g,"")||0),0);
        return {
          members:members.length,
          activeMembers:members.filter(member=>memberStatusCategory(member)!=="expired").length,
          classes:classes.length,
          revenue:paidRevenue,
          expiring:members.filter(member=>memberStatusCategory(member)==="expiring").length,
          bookings:state.bookings.length
        };
      }
      function mockAdminReport(range) {
        const selectedRange=["7d","30d","90d"].includes(range)?range:"30d";
        const count=selectedRange==="7d"?7:6;
        const labels=selectedRange==="7d"?["Mon","Tue","Wed","Thu","Fri","Sat","Sun"]
          :selectedRange==="90d"?["Jul","Aug","Sep","Oct","Nov","Dec"]:["W1","W2","W3","W4","W5","W6"];
        const revenueTotal=state.payments.filter(payment=>String(payment.status).toLowerCase()==="paid")
          .reduce((total,payment)=>total+Number(String(payment.amount).replace(/[^0-9.]/g,"")||0),0);
        const baseline=Math.max(revenueTotal,2400);
        const bookingBase=Math.max(state.bookings.length,18);
        const revenue=Array.from({length:count},(_,index)=>Math.round(baseline*(.55+((index*17)%37)/100)));
        const bookings=Array.from({length:count},(_,index)=>Math.round(bookingBase*(.55+((index*13)%31)/100)));
        const summaryByRange={
          "7d":{averageAttendance:86.9,attendanceChange:1.4,renewalRate:85.7,renewedMembers:264,eligibleMembers:308,monthlyRecurringRevenue:48920,mrrChange:6.4,newSignups:24,netSignups:15},
          "30d":{averageAttendance:88.4,attendanceChange:2.1,renewalRate:84.2,renewedMembers:1082,eligibleMembers:1284,monthlyRecurringRevenue:48920,mrrChange:6.4,newSignups:94,netSignups:62},
          "90d":{averageAttendance:89.1,attendanceChange:3.8,renewalRate:84.7,renewedMembers:3264,eligibleMembers:3852,monthlyRecurringRevenue:48920,mrrChange:6.4,newSignups:281,netSignups:181}
        };
        const defaultCategories={
          "7d":[92,89,84,76],
          "30d":[94,91,86,79],
          "90d":[95,92,87,81]
        };
        const renewalTrendByRange={
          "7d":[[36,10],[39,8],[35,11],[42,9],[45,7],[47,6]],
          "30d":[[168,43],[174,36],[166,47],[181,38],[190,34],[202,29]],
          "90d":[[482,132],[495,121],[478,139],[512,112],[526,105],[548,98]]
        };
        const periods={ "7d":7,"30d":30,"90d":90 };
        const cutoff=dateKey(addDays(today,-periods[selectedRange]));
        const periodBookings=state.bookings.filter(booking=>booking.date>=cutoff&&booking.date<=dateKey(today));
        const classById=new Map(getAdminClasses().map(item=>[String(item.id),item]));
        const checkInsByType={hiit:0,yoga:0,strength:0,cycle:0};
        periodBookings.filter(booking=>booking.status==="checked-in").forEach(booking=>{
          const type=classById.get(String(booking.classId))?.type;
          if(Object.prototype.hasOwnProperty.call(checkInsByType,type)) checkInsByType[type]++;
        });
        const checkInCount=Object.values(checkInsByType).reduce((sum,value)=>sum+value,0);
        const members=getAdminMembers();
        const activeMemberDelta=members.filter(member=>memberStatusCategory(member)!=="expired").length-4;
        const memberDelta=members.length-6;
        const currentPlanRevenue=getAdminPlans().reduce((sum,plan)=>{
          if(!plan.active) return sum;
          const monthlyPrice=String(plan.billingPeriod).toLowerCase().startsWith("year")?Number(plan.price)/12:Number(plan.price);
          return sum+monthlyPrice*Number(plan.subscribers||0);
        },0);
        const summary={
          ...summaryByRange[selectedRange],
          averageAttendance:Math.min(100,summaryByRange[selectedRange].averageAttendance+checkInCount*.1),
          renewalRate:Math.min(100,Math.max(0,summaryByRange[selectedRange].renewalRate+activeMemberDelta*.1)),
          renewedMembers:Math.max(0,summaryByRange[selectedRange].renewedMembers+activeMemberDelta),
          eligibleMembers:Math.max(0,summaryByRange[selectedRange].eligibleMembers+memberDelta),
          monthlyRecurringRevenue:Math.round(summaryByRange[selectedRange].monthlyRecurringRevenue*currentPlanRevenue/5298.5),
          newSignups:Math.max(0,summaryByRange[selectedRange].newSignups+memberDelta),
          netSignups:summaryByRange[selectedRange].netSignups+memberDelta
        };
        const categoryNames=["HIIT & Conditioning","Vinyasa Yoga & Mobility","Barbell Strength","Indoor Cycling"];
        const categoryTypes=["hiit","yoga","strength","cycle"];
        const attendanceByCategory=categoryNames.map((name,index)=>({
          name,value:Math.min(100,defaultCategories[selectedRange][index]+checkInsByType[categoryTypes[index]]*.2)
        }));
        const localActivity=periodBookings.length;
        const renewalTrend=renewalTrendByRange[selectedRange].map(([renewed,lapsed])=>({
          renewed:renewed+localActivity,lapsed
        }));
        return {labels,revenue,bookings,summary,attendanceByCategory,renewalTrend};
      }
      function mockApiRequest(path, options={}) {
        const method = (options.method || "GET").toUpperCase();
        const [route, query=""]=path.split("?");
        const requestDate=new URLSearchParams(query).get("date")||dateKey(today);
        const error = (status, message) => {
          const result = new Error(message);
          result.status = status;
          throw result;
        };
        if(route.startsWith("/admin/")&&(!state.authenticated||state.role!=="admin")) {
          return error(403,"You do not have permission to access administration data.");
        }
        if (path === "/auth/login" && method === "POST") {
          const body = JSON.parse(options.body || "{}");
          const email = String(body.email || "").trim();
          const knownUser = [
            {email:"trainer@gymcare.test",name:"Jamie Lee",role:"trainer"},
            {email:"admin@gymcare.test",name:"GymCare Admin",role:"admin"}
          ].find(account => account.email === email.toLowerCase());
          return {
            user: knownUser || {name:state.member.name || email.split("@")[0],email,role:"member"},
            accessToken:"mock-session-token"
          };
        }
        if (route === "/admin/dashboard" && method === "GET") {
          return sharedState.adminDashboard=mockAdminDashboard();
        }
        if (route === "/admin/reports" && method === "GET") {
          return sharedState.adminReport=mockAdminReport(new URLSearchParams(query).get("range")||"30d");
        }
        if (route === "/admin/classes" && method === "GET") return {classes:getAdminClasses()};
        if (route === "/admin/classes" && method === "POST") {
          const body=JSON.parse(options.body||"{}");
          const name=String(body.name||"").trim(), trainer=String(body.trainer||"").trim();
          const date=String(body.date||""), time=String(body.time||"").trim(), studio=String(body.studio||"").trim();
          const capacity=Number(body.capacity);
          if(!name||!trainer||!date||!time||!studio||!Number.isInteger(capacity)||capacity<1) return error(400,"Enter a class name, trainer, date, time, studio and valid capacity.");
          const cls={id:`admin-${Date.now()}-${Math.floor(Math.random()*1000)}`,name,trainer,date,time,studio,capacity,type:"strength",status:"Scheduled"};
          getAdminClasses().push(cls);
          return {class:cls};
        }
        const adminClassMatch=route.match(/^\/admin\/classes\/([^/]+)$/);
        if(adminClassMatch) {
          const id=decodeURIComponent(adminClassMatch[1]), classes=getAdminClasses(), index=classes.findIndex(cls=>cls.id===id);
          if(index<0) return error(404,"Class not found.");
          if(method==="PATCH") {
            const body=JSON.parse(options.body||"{}"), previous=classes[index];
            const next={...previous};
            for(const key of ["name","trainer","date","time","studio"]) if(body[key]!==undefined) next[key]=String(body[key]).trim();
            if(body.capacity!==undefined) next.capacity=Number(body.capacity);
            if(!next.name||!next.trainer||!next.date||!next.time||!next.studio||!Number.isInteger(next.capacity)||next.capacity<1) return error(400,"Class details are incomplete or invalid.");
            classes[index]=next;
            return {class:next};
          }
          if(method==="DELETE") {
            classes.splice(index,1);
            state.bookings=state.bookings.filter(booking=>booking.classId!==id);
            persist();
            return {success:true};
          }
        }
        if(route==="/admin/plans"&&method==="GET") return {plans:getAdminPlans()};
        if(route==="/admin/plans"&&method==="POST") {
          const body=JSON.parse(options.body||"{}"), name=String(body.name||"").trim(), price=Number(body.price);
          const billingPeriod=String(body.billingPeriod||"").trim(), description=String(body.description||"").trim();
          if(!name||!Number.isFinite(price)||price<0||!billingPeriod||!description) return error(400,"Enter a plan name, billing period, valid price and description.");
          const plan={id:`plan-${Date.now()}-${Math.floor(Math.random()*1000)}`,name,price,billingPeriod,description,active:true,subscribers:0};
          getAdminPlans().push(plan);
          return {plan};
        }
        const adminPlanMatch=route.match(/^\/admin\/plans\/([^/]+)$/);
        if(adminPlanMatch&&method==="PATCH") {
          const id=decodeURIComponent(adminPlanMatch[1]), plan=getAdminPlans().find(item=>item.id===id);
          if(!plan) return error(404,"Membership plan not found.");
          const body=JSON.parse(options.body||"{}");
          if(typeof body.active==="boolean") plan.active=body.active;
          if(body.name!==undefined) plan.name=String(body.name).trim();
          if(body.price!==undefined) plan.price=Number(body.price);
          if(body.billingPeriod!==undefined) plan.billingPeriod=String(body.billingPeriod).trim();
          if(body.description!==undefined) plan.description=String(body.description).trim();
          if(!plan.name||!Number.isFinite(plan.price)||plan.price<0||!String(plan.billingPeriod||"").trim()||!String(plan.description||"").trim()) return error(400,"Plan details are invalid.");
          return {plan};
        }
        if(route==="/admin/members"&&method==="GET") return {members:getAdminMembers()};
        if(route==="/admin/subscriptions"&&method==="GET") return {subscriptions:getAdminMembers()};
        if(route==="/admin/staff"&&method==="GET") return {staff:getAdminStaff()};
        if (route === "/trainer/classes" && method === "GET") {
          return {classes:buildMockTrainerClasses(requestDate)};
        }
        const rosterMatch = route.match(/^\/trainer\/classes\/([^/]+)\/roster$/);
        if (rosterMatch && method === "GET") {
          const classId=decodeURIComponent(rosterMatch[1]);
          const classExists=getAdminClasses().some(cls=>cls.id===classId&&cls.trainer===(currentUser?.name||"Jamie Lee"));
          if(!classExists) return error(404,"Class roster not found.");
          const members=state.bookings.filter(booking=>booking.classId===classId&&booking.date===requestDate).map(booking=>({
            id:booking.id,bookingId:booking.id,memberId:booking.memberId,name:booking.memberName,
            date:booking.date,status:booking.status
          }));
          return {members};
        }
        if (path === "/trainer/attendance" && method === "PATCH") {
          const body = JSON.parse(options.body || "{}");
          const booking=state.bookings.find(item=>item.id===body.bookingId&&item.classId===body.classId);
          if(!booking) return error(404,"Member booking not found.");
          if(!["booked","checked-in"].includes(body.status)) return error(400,"Attendance status is invalid.");
          booking.status=body.status;
          persist();
          return {booking};
        }
        return error(404,"The requested resource was not found.");
      }
      async function apiRequest(path, options={}) {
        const route=path.split("?")[0];
        if(route.startsWith("/admin/")&&(!state.authenticated||state.role!=="admin")) {
          const error=new Error("You do not have permission to access administration data.");
          error.status=403;
          throw error;
        }
        if (USE_MOCK_AUTH) return mockApiRequest(path, options);
        let response;
        try {
          response = await fetch(`${API_BASE_URL}${path}`, {
            ...options,
            headers: { "Content-Type":"application/json", ...(authToken?{Authorization:`Bearer ${authToken}`}:{ }), ...(options.headers||{}) }
          });
        } catch (error) {
          throw new Error("Cannot reach the GymCare API. Check that the server is running and try again.");
        }
        const text = await response.text();
        let data = {};
        if (text) {
          try { data = JSON.parse(text); }
          catch (error) { throw new Error("The GymCare API returned an invalid response."); }
        }
        if (!response.ok) {
          const error = new Error(response.status===401?"Your session is invalid or has expired. Please sign in again.":response.status===403?"You do not have permission to access this resource.":data.message||`Request failed (${response.status}).`);
          error.status = response.status;
          throw error;
        }
        return data;
      }
      async function login(email, password) {
        const data = await apiRequest("/auth/login", {method:"POST",body:JSON.stringify({email,password})});
        const user = data.user || data;
        const role = String(user.role||"").toLowerCase();
        if (!["member","trainer","admin"].includes(role)) throw new Error("Your account has an unsupported role.");
        const token=data.accessToken||data.token;
        if(typeof token!=="string"||!token.trim()) throw new Error("The GymCare API did not return an access token.");
        return { user:{name:user.displayName||user.name||email.split("@")[0],email:user.email||email,role}, token };
      }
      function showRoleView(role) {
        if (!state.authenticated || role!==state.role || !["member","trainer","admin"].includes(role)) { showAuth(); return; }
        $("#authView").classList.add("hidden");
        $("#appView").classList.toggle("hidden", role!=="member");
        $("#trainerView").classList.toggle("hidden", role!=="trainer");
        $("#adminView").classList.toggle("hidden", role!=="admin");
        document.body.dataset.view = role;
        if (role==="trainer") {
          selectedTrainerDayOffset=0;
          selectedTrainerDate=dateKey(today);
          initializeTrainerSpace();
        }
        if (role==="admin") {
          $("#adminUserName").textContent=currentUser.name;
          activeAdminSection="dashboard";
          if(!adminWorkspaceRestored) {
            try {
              restoreAdminWorkspace(state.adminWorkspace);
            } catch(error) {
              console.error("GymCare could not restore the saved admin workspace.",error);
            }
            adminWorkspaceRestored=true;
          }
          showAdminSection(activeAdminSection);
          loadAdminDashboard();
        }
      }
      let activeAdminSection="dashboard";
      let selectedAdminRange="30d";
      function adminCollection(data,key) {
        const records=Array.isArray(data)?data:data?.[key];
        if(!Array.isArray(records)) throw new Error(`The GymCare API returned an invalid ${key} list.`);
        return records;
      }
      function normalizeAdminClasses(data) {
        return adminCollection(data,"classes").map(record=>{
          const item={
            id:String(record.id||record.classId||""),name:String(record.name||record.className||""),
            trainer:String(record.trainer||record.trainerName||""),date:String(record.date||record.classDate||dateKey(today)),
            time:String(record.time||"—"),studio:String(record.studio||"—"),capacity:Number(record.capacity??record.maxCapacity??0),
            type:String(record.type||"strength"),status:String(record.status||"Scheduled"),
            trainerId:String(record.trainerId||record.trainer_id||"")
          };
          if(!item.id||!item.name||!item.trainer||!Number.isInteger(item.capacity)||item.capacity<1) {
            throw new Error("The GymCare API returned incomplete class details.");
          }
          return item;
        });
      }
      function normalizeAdminMembers(data,key="members") {
        return adminCollection(data,key).map((record,index)=>({
          ...record,id:String(record.id||record.memberId||`member-${index+1}`),
          name:String(record.displayName||record.name||"GymCare member"),
          email:String(record.email||""),status:String(record.membershipStatus||record.status||"active"),
          plan:String(record.planName||record.plan||"Membership"),
          expires:String(record.expires||record.expiryDate||record.expiry||"")
        }));
      }
      function normalizeAdminPlans(data) {
        return adminCollection(data,"plans").map((record,index)=>{
          const plan={...record,id:String(record.id||record.planId||`plan-${index+1}`),name:String(record.name||record.planName||""),price:Number(record.price??record.monthlyPrice??0),billingPeriod:String(record.billingPeriod||record.period||"month"),description:String(record.description||""),active:record.active!==false,subscribers:Number(record.subscribers??record.memberCount??0)};
          if(!plan.name||!Number.isFinite(plan.price)||plan.price<0) throw new Error("The GymCare API returned an invalid membership plan.");
          return plan;
        });
      }
      function normalizeAdminStaff(data) {
        return adminCollection(data,"staff").map((record,index)=>{
          const id=String(record.id||record.trainerId||record.trainer_id||`staff-${index+1}`);
          return {
            id,name:String(record.displayName||record.name||"Staff member"),
            trainerId:String(record.trainerId||record.trainer_id||id),
            specialty:String(record.specialty||record.speciality||record.role||record.title||"GymCare trainer"),
            initials:String(record.initials||record.avatarInitials||initials(record.displayName||record.name||"Staff member")),
            legacyTrainerNames:Array.isArray(record.legacyTrainerNames)?record.legacyTrainerNames.map(name=>String(name)).filter(Boolean):[],
            active:record.active!==false
          };
        });
      }
      function adminCurrency(value) {
        const amount=Number(value);
        return Number.isFinite(amount)?new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",maximumFractionDigits:0}).format(amount):"$0";
      }
      function adminDate(value) {
        const date=new Date(`${String(value||"")}T12:00:00`);
        return Number.isNaN(date.getTime())?"Date not set":formatDate(date,{month:"short",day:"numeric"});
      }
      function adminTimeValue(value) {
        const match=String(value||"").match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
        if(!match) return Number.MAX_SAFE_INTEGER;
        return (Number(match[1])%12+(match[3].toUpperCase()==="PM"?12:0))*60+Number(match[2]);
      }
      function adminReportViewModel(report,range=selectedAdminRange) {
        const defaults={
          "7d":{averageAttendance:86.9,attendanceChange:1.4,renewalRate:85.7,renewedMembers:264,eligibleMembers:308,monthlyRecurringRevenue:48920,mrrChange:6.4,newSignups:24,netSignups:15},
          "30d":{averageAttendance:88.4,attendanceChange:2.1,renewalRate:84.2,renewedMembers:1082,eligibleMembers:1284,monthlyRecurringRevenue:48920,mrrChange:6.4,newSignups:94,netSignups:62},
          "90d":{averageAttendance:89.1,attendanceChange:3.8,renewalRate:84.7,renewedMembers:3264,eligibleMembers:3852,monthlyRecurringRevenue:48920,mrrChange:6.4,newSignups:281,netSignups:181}
        };
        const summary={...defaults[range],...(report?.summary||{})};
        const numericKeys=["averageAttendance","attendanceChange","renewalRate","renewedMembers","eligibleMembers","monthlyRecurringRevenue","mrrChange","newSignups","netSignups"];
        numericKeys.forEach(key=>{
          summary[key]=Number(summary[key]);
          if(!Number.isFinite(summary[key])||(summary[key]<0&&key!=="attendanceChange"&&key!=="mrrChange")) {
            throw new Error("The GymCare API returned invalid performance summary data.");
          }
          if((key==="averageAttendance"||key==="renewalRate")&&summary[key]>100) {
            throw new Error("The GymCare API returned invalid performance summary data.");
          }
        });
        const defaultCategories={
          "7d":[92,89,84,76],
          "30d":[94,91,86,79],
          "90d":[95,92,87,81]
        };
        const categoryNames=["HIIT & Conditioning","Vinyasa Yoga & Mobility","Barbell Strength","Indoor Cycling"];
        const categories=Array.isArray(report?.attendanceByCategory)?report.attendanceByCategory:categoryNames.map((name,index)=>({name,value:defaultCategories[range][index]}));
        if(!categories.length) throw new Error("The GymCare API returned no class attendance categories.");
        const attendanceByCategory=categories.map(item=>{
          const name=String(item.name||item.category||"");
          const value=Number(item.value??item.percentage);
          if(!name||!Number.isFinite(value)||value<0||value>100) throw new Error("The GymCare API returned invalid class attendance data.");
          return {name,value};
        });
        const trendDefaults={
          "7d":[[36,10],[39,8],[35,11],[42,9],[45,7],[47,6]],
          "30d":[[168,43],[174,36],[166,47],[181,38],[190,34],[202,29]],
          "90d":[[482,132],[495,121],[478,139],[512,112],[526,105],[548,98]]
        };
        const months=["Jul","Aug","Sep","Oct","Nov","Dec"];
        const trend=Array.isArray(report?.renewalTrend)?report.renewalTrend:trendDefaults[range].map(([renewed,lapsed],index)=>({month:months[index],renewed,lapsed}));
        if(trend.length!==6) throw new Error("The GymCare API returned invalid monthly renewal data.");
        const renewalTrend=trend.map((item,index)=>{
          const month=String(item.month||months[index]);
          const renewed=Number(item.renewed),lapsed=Number(item.lapsed);
          if(!Number.isFinite(renewed)||renewed<0||!Number.isFinite(lapsed)||lapsed<0) throw new Error("The GymCare API returned invalid monthly renewal data.");
          return {month,renewed,lapsed};
        });
        return {summary,attendanceByCategory,renewalTrend};
      }
      function renderAdminReports(report) {
        if(!report) return;
        const model=adminReportViewModel(report,selectedAdminRange);
        const summary=model.summary;
        const items=[
          {label:"Avg. Class Attendance",value:`${summary.averageAttendance.toFixed(1)}%`,detail:`${summary.attendanceChange>=0?"+":""}${summary.attendanceChange.toFixed(1)}% vs prior period`},
          {label:"Renewal Rate",value:`${summary.renewalRate.toFixed(1)}%`,detail:`${summary.renewedMembers.toLocaleString("en-US")} of ${summary.eligibleMembers.toLocaleString("en-US")} members`},
          {label:"Monthly Recurring Revenue",value:adminCurrency(summary.monthlyRecurringRevenue),detail:`${summary.mrrChange>=0?"+":""}${summary.mrrChange.toFixed(1)}% MoM`},
          {label:"New Signups",value:summary.newSignups.toLocaleString("en-US"),detail:`Net ${summary.netSignups>=0?"+":""}${summary.netSignups.toLocaleString("en-US")} after churn`}
        ];
        $("#adminReportKpis").innerHTML=items.map(item=>`<article class="admin-report-kpi"><span class="admin-report-kpi-label">${escapeHtml(item.label)}</span><strong class="admin-report-kpi-value">${escapeHtml(item.value)}</strong><span class="admin-report-kpi-detail">${escapeHtml(item.detail)}</span></article>`).join("");
        $("#adminAttendanceCategories").innerHTML=model.attendanceByCategory.map((item,index)=>`<div class="admin-attendance-row"><div class="admin-attendance-heading"><span>${escapeHtml(item.name)}</span><strong>${item.value.toFixed(0)}%</strong></div><div class="admin-attendance-track" role="img" aria-label="${escapeHtml(item.name)}: ${item.value.toFixed(1)} percent"><span class="admin-attendance-fill ${index%2?"is-accent":"is-brand"}" style="width:${item.value}%"></span></div></div>`).join("");
        const maxValue=Math.max(...model.renewalTrend.flatMap(item=>[item.renewed,item.lapsed]),1);
        const chartTop=14,chartBottom=119,chartHeight=chartBottom-chartTop,groupWidth=500/6,barWidth=14,barGap=5;
        const grid=[14,49,84,119].map(y=>`<line class="admin-renewal-gridline" x1="20" y1="${y}" x2="520" y2="${y}"/>`).join("");
        const bars=model.renewalTrend.map((item,index)=>{
          const x=20+index*groupWidth+(groupWidth-(barWidth*2+barGap))/2;
          const renewedHeight=item.renewed/maxValue*chartHeight;
          const lapsedHeight=item.lapsed/maxValue*chartHeight;
          const renewedY=chartBottom-renewedHeight,lapsedY=chartBottom-lapsedHeight;
          const center=x+barWidth+barGap/2;
          return `<g><rect class="admin-renewal-bar is-renewed" x="${x}" y="${renewedY.toFixed(2)}" width="${barWidth}" height="${renewedHeight.toFixed(2)}" rx="3"><title>${escapeHtml(item.month)} renewed: ${item.renewed}</title></rect><rect class="admin-renewal-bar is-lapsed" x="${x+barWidth+barGap}" y="${lapsedY.toFixed(2)}" width="${barWidth}" height="${lapsedHeight.toFixed(2)}" rx="3"><title>${escapeHtml(item.month)} lapsed: ${item.lapsed}</title></rect><text class="admin-renewal-month" x="${center}" y="139" text-anchor="middle">${escapeHtml(item.month)}</text></g>`;
        }).join("");
        $("#adminReportChart").innerHTML=`<svg viewBox="0 0 540 150" role="img" aria-label="Monthly renewal trend from July to December 2026">${grid}${bars}</svg>`;
        $("#adminRenewalLegend").innerHTML='<span><i class="is-renewed"></i>Renewed</span><span><i class="is-lapsed"></i>Lapsed</span>';
      }
      function daysUntilExpiry(member) {
        const expiry=String(member.expires||"");
        if(!expiry) return null;
        const days=Math.ceil((new Date(`${expiry}T23:59:59`)-new Date())/86400000);
        return Number.isFinite(days)?days:null;
      }
      function renderAdminKpis() {
        const summary=sharedState.adminDashboard||{}, members=sharedState.adminMembers||[], classes=sharedState.adminClasses||[];
        const active=summary.activeMembers??members.filter(member=>memberStatusCategory(member)!=="expired").length;
        const revenue=summary.revenue??summary.monthlyRevenue??0;
        const classCount=summary.classes??classes.length;
        const expiring=summary.expiring??summary.expiringSoon??members.filter(member=>memberStatusCategory(member)==="expiring").length;
        const items=[
          {label:"Active members",value:Number(active).toLocaleString("en-US"),icon:"i-user"},
          {label:"Revenue this month",value:adminCurrency(revenue),icon:"i-wallet"},
          {label:"Scheduled classes",value:Number(classCount).toLocaleString("en-US"),icon:"i-calendar"},
          {label:"Expiring soon",value:Number(expiring).toLocaleString("en-US"),icon:"i-clock"}
        ];
        $("#adminKpis").innerHTML=items.map(item=>`<article class="admin-kpi"><div><span class="admin-kpi-label">${item.label}</span><strong class="admin-kpi-value">${escapeHtml(item.value)}</strong></div><span class="admin-kpi-icon"><svg class="icon"><use href="#${item.icon}"/></svg></span></article>`).join("");
      }
      function renderAdminDonut() {
        const members=sharedState.adminMembers||[];
        const categories=[
          {key:"active",label:"Active",color:"#0f3d4c"},
          {key:"expired",label:"Expired",color:"#e11d48"},
          {key:"expiring",label:"Expiring",color:"#eab308"}
        ];
        const counts=categories.map(category=>members.filter(member=>memberStatusCategory(member)===category.key).length);
        const total=counts.reduce((sum,value)=>sum+value,0);
        let offset=0;
        const segments=categories.map((category,index)=>{
          const share=total?counts[index]/total*100:0;
          const segment=`<circle class="admin-donut-segment" cx="60" cy="60" r="44" pathLength="100" stroke="${category.color}" stroke-dasharray="${share} ${100-share}" stroke-dashoffset="${-offset}"/>`;
          offset+=share;
          return segment;
        }).join("");
        $("#adminMembersDonut").innerHTML=`<svg viewBox="0 0 120 120" aria-hidden="true"><circle class="admin-donut-track" cx="60" cy="60" r="44"/><g>${segments}</g></svg>`;
        $("#adminMembersTotal").textContent=total.toLocaleString("en-US");
        $("#adminMembersLegend").innerHTML=categories.map((category,index)=>{
          const percent=total?Math.round(counts[index]/total*100):0;
          return `<div class="admin-donut-legend-row"><span><i style="background:${category.color}"></i>${category.label}</span><strong>${counts[index].toLocaleString("en-US")}</strong><small>${percent}%</small></div>`;
        }).join("");
      }
      function renderAdminTrend(targetId,data) {
        const output=$(targetId);
        if(!output) return;
        const labels=Array.isArray(data?.labels)?data.labels.map(String):[];
        const revenue=Array.isArray(data?.revenue)?data.revenue.map(Number):[];
        const bookings=Array.isArray(data?.bookings)?data.bookings.map(Number):[];
        if(!labels.length||revenue.length!==labels.length||bookings.length!==labels.length||[...revenue,...bookings].some(value=>!Number.isFinite(value)||value<0)) {
          output.textContent="The GymCare API returned invalid report data.";
          return;
        }
        const left=42,right=554,top=18,bottom=176,width=right-left,height=bottom-top;
        const maxRevenue=Math.max(...revenue,1),maxBookings=Math.max(...bookings,1);
        const points=(values,max)=>values.map((value,index)=>({
          x:left+(labels.length===1?width/2:index*width/(labels.length-1)),
          y:bottom-(value/max)*(height*.86)
        }));
        const revenuePoints=points(revenue,maxRevenue),bookingPoints=points(bookings,maxBookings);
        const path=items=>items.map((point,index)=>`${index?"L":"M"}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(" ");
        const area=`${path(revenuePoints)} L${right} ${bottom} L${left} ${bottom} Z`;
        const grid=[0,1,2,3].map(index=>{
          const y=top+index*height/3, revenueValue=Math.round(maxRevenue*(1-index/3)), bookingValue=Math.round(maxBookings*(1-index/3));
          const revenueLabel=revenueValue>=1000?`$${Math.round(revenueValue/1000)}k`:`$${revenueValue}`;
          return `<line class="admin-chart-grid" x1="${left}" y1="${y.toFixed(1)}" x2="${right}" y2="${y.toFixed(1)}"/><text class="admin-chart-axis" x="${left-7}" y="${(y+3).toFixed(1)}" text-anchor="end">${revenueLabel}</text><text class="admin-chart-axis" x="${right+8}" y="${(y+3).toFixed(1)}" text-anchor="start">${bookingValue}</text>`;
        }).join("");
        const xLabels=labels.map((label,index)=>`<text class="admin-chart-axis" x="${revenuePoints[index].x.toFixed(1)}" y="204" text-anchor="middle">${escapeHtml(label)}</text>`).join("");
        const dots=revenuePoints.map(point=>`<circle class="admin-chart-dot" cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="3.5"/>`).join("");
        output.innerHTML=`<svg viewBox="0 0 640 216" preserveAspectRatio="none" aria-hidden="true">${grid}<path class="admin-chart-area" d="${area}"/><path class="admin-chart-bookings" d="${path(bookingPoints)}"/><path class="admin-chart-revenue" d="${path(revenuePoints)}"/>${dots}${xLabels}</svg>`;
      }
      function renderAdminEventRows(classes,withActions=true) {
        if(!classes.length) return '<div class="admin-empty">No classes are scheduled for today.</div>';
        const colors={strength:"#00b8a9",yoga:"#0f3d4c",cycle:"#eab308",hiit:"#2563a8"};
        return classes.map(cls=>{
          const color=colors[cls.type]||"var(--accent)";
          const actions=withActions?`<span class="admin-event-actions"><button class="admin-row-action" type="button" data-admin-action="class-edit" data-class-id="${escapeHtml(cls.id)}">Edit</button><button class="admin-row-action danger" type="button" data-admin-action="class-delete" data-class-id="${escapeHtml(cls.id)}">Delete</button></span>`:"";
          return `<div class="admin-event-row"><i class="admin-event-dot" style="background:${color}"></i><div class="admin-event-main"><strong>${escapeHtml(cls.name)}</strong><span>${escapeHtml(cls.trainer)} · ${escapeHtml(cls.studio)}</span></div><span class="admin-event-time">${escapeHtml(cls.time)}</span>${actions}</div>`;
        }).join("");
      }
      function renderAdminClassTable() {
        const classes=sharedState.adminClasses||[], output=$("#adminClassesList");
        output.innerHTML=classes.length?`<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Class</th><th>Trainer</th><th>Date &amp; time</th><th>Studio</th><th>Capacity</th><th></th></tr></thead><tbody>${classes.map(cls=>`<tr><td><strong>${escapeHtml(cls.name)}</strong><small>${escapeHtml(cls.status)}</small></td><td>${escapeHtml(cls.trainer)}</td><td>${escapeHtml(adminDate(cls.date))} · ${escapeHtml(cls.time)}</td><td>${escapeHtml(cls.studio)}</td><td>${Number(cls.capacity).toLocaleString("en-US")}</td><td class="admin-table-actions"><button class="admin-row-action" type="button" data-admin-action="class-edit" data-class-id="${escapeHtml(cls.id)}">Edit</button><button class="admin-row-action danger" type="button" data-admin-action="class-delete" data-class-id="${escapeHtml(cls.id)}">Delete</button></td></tr>`).join("")}</tbody></table></div>`:'<div class="admin-empty">No classes scheduled. Add a class to get started.</div>';
      }
      function subscriptionRows(query="",compact=false) {
        const search=query.trim().toLowerCase();
        const members=(sharedState.adminMembers||[]).filter(member=>`${member.name} ${member.email} ${member.plan}`.toLowerCase().includes(search))
          .filter(member=>!compact||memberStatusCategory(member)!=="active")
          .sort((first,second)=>(daysUntilExpiry(first)??Infinity)-(daysUntilExpiry(second)??Infinity));
        if(!members.length) return '<div class="admin-empty">No matching subscriptions found.</div>';
        return members.map(member=>{
          const days=daysUntilExpiry(member), category=memberStatusCategory(member);
          const expiryText=category==="expired"?"Expired":days===0?"Expires today":`Expires in ${days} days`;
          const badgeClass=category==="expired"?"admin-expiry-badge expired":"admin-expiry-badge";
          return `<div class="admin-subscription-row"><div class="admin-subscription-person"><strong>${escapeHtml(member.name)}</strong><span>${escapeHtml(member.plan)} · ${escapeHtml(adminDate(member.expires))}${compact?"":` · ${escapeHtml(member.email)}`}</span></div><span class="${badgeClass}">${escapeHtml(expiryText)}</span></div>`;
        }).join("");
      }
      function renderAdminClientTable() {
        const members=sharedState.adminMembers||[];
        $("#adminClientsList").innerHTML=members.length?`<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Member</th><th>Email</th><th>Plan</th><th>Expiry</th><th>Status</th></tr></thead><tbody>${members.map(member=>`<tr><td><strong>${escapeHtml(member.name)}</strong></td><td>${escapeHtml(member.email||"—")}</td><td>${escapeHtml(member.plan)}</td><td>${escapeHtml(adminDate(member.expires))}</td><td><span class="admin-status-pill ${memberStatusCategory(member)}">${escapeHtml(memberStatusCategory(member))}</span></td></tr>`).join("")}</tbody></table></div>`:'<div class="admin-empty">No members found.</div>';
      }
      function renderAdminStaff() {
        const staff=(sharedState.adminStaff||[]).filter(person=>person.active!==false);
        const query=$("#adminStaffSearch").value.trim().toLowerCase();
        const filtered=staff.filter(person=>`${person.name} ${person.specialty}`.toLowerCase().includes(query));
        $("#adminStaffCount").textContent=String(staff.length);
        $("#adminStaffList").innerHTML=filtered.length?filtered.map(person=>{
          const assigned=adminClassesForStaff(person);
          const countLabel=`${assigned.length} assigned ${assigned.length===1?"class":"classes"}`;
          return `<button class="admin-staff-card" type="button" data-admin-staff-id="${escapeHtml(person.id)}" aria-haspopup="dialog" aria-label="View ${escapeHtml(person.name)} schedule, ${escapeHtml(countLabel)}"><span class="admin-staff-card-top"><span class="admin-staff-avatar" aria-hidden="true">${escapeHtml(person.initials||initials(person.name))}</span><span class="admin-staff-card-heading"><strong>${escapeHtml(person.name)}</strong><small>${escapeHtml(person.specialty)}</small></span><span class="admin-staff-chevron" aria-hidden="true">&gt;</span></span><span class="admin-staff-card-footer"><span class="admin-staff-meta">${assigned.length} assigned ${assigned.length===1?"class":"classes"}</span><span class="admin-staff-action">View schedule</span></span></button>`;
        }).join(""):`<div class="admin-empty">${staff.length?"No trainers match your search.":"No staff members found."}</div>`;
      }
      function adminClassesForStaff(person) {
        const staffIds=[person.id,person.trainerId].filter(Boolean).map(String);
        const staffName=String(person.name||"").trim().toLowerCase();
        const legacyNames=(person.legacyTrainerNames||[]).map(name=>String(name).trim().toLowerCase());
        return (sharedState.adminClasses||[]).filter(cls=>{
          const trainerId=String(cls.trainerId||cls.trainer_id||"");
          const trainerName=String(cls.trainer||cls.trainerName||"").trim().toLowerCase();
          return (trainerId&&staffIds.includes(trainerId))||(staffName&&trainerName===staffName)||legacyNames.includes(trainerName);
        });
      }
      function openAdminStaffDialog(staffId,trigger) {
        if(!state.authenticated||state.role!=="admin") return;
        const person=(sharedState.adminStaff||[]).find(item=>String(item.id)===String(staffId));
        if(!person) { $("#adminMessage").textContent="That staff member is no longer available."; return; }
        const classes=adminClassesForStaff(person);
        adminDialogTrigger=trigger||null;
        const classMarkup=classes.length?classes.map(cls=>`<div class="admin-staff-class-row"><span><strong>${escapeHtml(cls.name)}</strong><small>${escapeHtml(adminDate(cls.date))} · ${escapeHtml(cls.time)}</small></span><span>${escapeHtml(cls.studio)}</span></div>`).join(""):'<div class="admin-empty">No classes are currently assigned.</div>';
        $("#adminDialogRoot").innerHTML=`<div class="admin-dialog-backdrop" data-admin-dialog-close><section class="admin-dialog admin-staff-dialog" id="adminStaffDialog" role="dialog" aria-modal="true" aria-labelledby="adminStaffDialogTitle"><div class="admin-staff-dialog-heading"><div><p class="eyebrow">TRAINER SCHEDULE</p><h2 id="adminStaffDialogTitle">${escapeHtml(person.name)}</h2></div><button class="btn btn-quiet" type="button" data-admin-dialog-close id="adminStaffDialogClose" aria-label="Close trainer schedule">×</button></div><div class="admin-staff-specialty"><span>Specialty</span><strong>${escapeHtml(person.specialty||"GymCare trainer")}</strong></div><div class="admin-staff-assigned"><strong>${classes.length}</strong><span>assigned ${classes.length===1?"class":"classes"}</span></div><section class="admin-staff-class-list" aria-labelledby="adminStaffClassesTitle"><h3 id="adminStaffClassesTitle">Assigned classes</h3>${classMarkup}</section><div class="admin-dialog-actions"><button class="btn btn-outline" type="button" data-admin-dialog-close>Close</button></div></section></div>`;
        $("#adminStaffDialogClose").focus();
      }
      function closeAdminDialog() {
        $("#adminDialogRoot").textContent="";
        document.body.classList.remove("admin-report-print-active");
        if(adminDialogTrigger?.isConnected) adminDialogTrigger.focus();
        adminDialogTrigger=null;
      }
      function openAdminReportPrintPreview(trigger) {
        if(!state.authenticated||state.role!=="admin") return;
        const rangeLabels={"7d":"Last 7 Days","30d":"Last 30 Days","90d":"Last 90 Days"};
        const categories=$("#adminAttendanceCategories").innerHTML;
        const chart=$("#adminReportChart").innerHTML;
        const legend=$("#adminRenewalLegend").innerHTML;
        adminDialogTrigger=trigger||null;
        document.body.classList.add("admin-report-print-active");
        $("#adminDialogRoot").innerHTML=`<div class="admin-dialog-backdrop admin-report-print-backdrop" data-admin-dialog-close><section class="admin-dialog admin-report-print-dialog" id="adminReportPrintDialog" role="dialog" aria-modal="true" aria-labelledby="adminReportPrintTitle"><div class="admin-report-print-heading"><div><p class="eyebrow">GYMCARE ADMIN / PERFORMANCE &amp; ATTENDANCE</p><h2 id="adminReportPrintTitle">Reports Summary</h2><p>${escapeHtml(rangeLabels[selectedAdminRange]||rangeLabels["30d"])} · Prepared ${escapeHtml(formatDate(today,{month:"short",day:"numeric",year:"numeric"}))}</p></div><button class="btn btn-quiet" type="button" data-admin-dialog-close aria-label="Close print summary">×</button></div><div class="admin-report-print-kpis">${$("#adminReportKpis").innerHTML}</div><div class="admin-report-print-charts"><section><h3>Attendance by Class Category</h3>${categories}</section><section><h3>Monthly Renewal Trend</h3>${chart}${legend}</section></div><div class="admin-dialog-actions admin-report-print-actions"><button class="btn btn-outline" type="button" data-admin-dialog-close>Close</button><button class="btn admin-report-print-button" type="button" data-admin-action="report-print-confirm">Print summary</button></div></section></div>`;
        $("#adminReportPrintDialog").querySelector('[data-admin-dialog-close]').focus();
      }
      function renderAdminPlans() {
        const plans=sharedState.adminPlans||[];
        $("#adminPlansList").innerHTML=plans.length?plans.map(plan=>`<article class="admin-plan-card"><div class="admin-plan-card-top"><div class="admin-plan-card-heading"><h3>${escapeHtml(plan.name)}</h3><p class="admin-plan-period">${escapeHtml(plan.billingPeriod||"Monthly")}</p></div><strong class="admin-plan-price">${adminCurrency(plan.price)}</strong></div><p class="admin-plan-description">${escapeHtml(plan.description||"GymCare membership plan")}</p><div class="admin-plan-footer"><button class="admin-plan-toggle" type="button" role="switch" aria-checked="${String(Boolean(plan.active))}" aria-label="${plan.active?"Pause":"Activate"} ${escapeHtml(plan.name)}" data-admin-action="plan-toggle" data-plan-id="${escapeHtml(plan.id)}" data-plan-active="${String(!plan.active)}"><span class="admin-plan-switch" aria-hidden="true"></span><span>${plan.active?"Active":"Paused"}</span></button><button class="admin-plan-edit" type="button" data-admin-action="plan-edit" data-plan-id="${escapeHtml(plan.id)}">Edit Plan</button></div></article>`).join(""):'<div class="admin-empty">No membership plans found.</div>';
      }
      function renderAdminDashboard() {
        renderAdminKpis();
        renderAdminDonut();
        const todayClasses=(sharedState.adminClasses||[]).filter(cls=>!cls.date||cls.date===dateKey(today)).slice().sort((first,second)=>adminTimeValue(first.time)-adminTimeValue(second.time));
        $("#adminTodayEvents").innerHTML=renderAdminEventRows(todayClasses);
        $("#adminDashboardSubscriptions").innerHTML=subscriptionRows($("#adminSubscriptionSearch").value,true);
        renderAdminClassTable();
        $("#adminSubscriptionsList").innerHTML=subscriptionRows($("#adminSubscriptionsSearch").value);
        renderAdminClientTable();
        renderAdminStaff();
        renderAdminPlans();
        if(sharedState.adminReport) {
          renderAdminTrend("#adminTrendChart",sharedState.adminReport);
          renderAdminReports(sharedState.adminReport);
        }
      }
      function showAdminSection(section) {
        if(!state.authenticated||state.role!=="admin") return;
        const sections=["dashboard","classes","subscriptions","clients","staff","plans","reports"];
        if(!sections.includes(section)) return;
        activeAdminSection=section;
        sections.forEach(name=>{
          $(`#admin${name[0].toUpperCase()+name.slice(1)}Section`).classList.toggle("hidden",name!==section);
        });
        $$("[data-admin-section]").forEach(button=>{
          const active=button.dataset.adminSection===section;
          button.classList.toggle("active",active);
          if(button.classList.contains("admin-nav-item")) button.setAttribute("aria-current",active?"page":"false");
        });
        const breadcrumbs={
          dashboard:"GymCare Admin / Overview",
          classes:"GymCare Admin / Class Schedule",
          subscriptions:"GymCare Admin / Subscriptions",
          clients:"GymCare Admin / Clients",
          staff:"GymCare Admin / Team Directory",
          plans:"GymCare Admin / Membership Catalog",
          reports:"GymCare Admin / Performance & Attendance"
        };
        $("#adminView").classList.toggle("admin-reports-layout",section==="reports");
        $("#adminBreadcrumb").textContent=breadcrumbs[section];
        $("#adminSectionTitle").textContent=section[0].toUpperCase()+section.slice(1);
      }
      async function loadAdminTrend(range=selectedAdminRange) {
        selectedAdminRange=range;
        $("#adminChartRange").value=range;
        $("#adminReportRange").value=range;
        try {
          const report=await apiRequest(`/admin/reports?range=${encodeURIComponent(range)}`);
          if(!state.authenticated||state.role!=="admin") return;
          if(!report||!Array.isArray(report.labels)||!Array.isArray(report.revenue)||!Array.isArray(report.bookings)) {
            throw new Error("The GymCare API returned invalid report data.");
          }
          sharedState.adminReport=report;
          renderAdminTrend("#adminTrendChart",report);
          renderAdminReports(report);
        } catch(error) {
          if(error.status===401) { logout(error.message); return; }
          $("#adminTrendChart").textContent=error.message;
          $("#adminReportChart").textContent=error.message;
          $("#adminReportKpis").textContent=error.message;
          $("#adminAttendanceCategories").textContent=error.message;
          $("#adminRenewalLegend").textContent="";
        }
      }
      function syncAdminMemberStateFromStorage() {
        let serialized;
        try {
          serialized=localStorage.getItem(STORAGE_KEY);
        } catch(error) {
          console.error("GymCare could not read shared member state.",error);
          throw new Error("Could not read the shared member state.");
        }
        if(!serialized) throw new Error("Shared member state is unavailable.");
        let saved;
        try {
          saved=JSON.parse(serialized);
        } catch(error) {
          console.error("GymCare shared member state is invalid.",error);
          throw new Error("Shared member state is invalid.");
        }
        if(!saved||typeof saved!=="object"||Array.isArray(saved)) throw new Error("Shared member state has an invalid format.");
        if(saved.member!==undefined&&(!saved.member||typeof saved.member!=="object"||Array.isArray(saved.member))) {
          throw new Error("Shared member profile has an invalid format.");
        }
        if(saved.bookings!==undefined&&!Array.isArray(saved.bookings)) throw new Error("Shared member bookings have an invalid format.");
        if(saved.adminWorkspace!==undefined) restoreAdminWorkspace(saved.adminWorkspace);
        if(saved.member) {
          const member={...state.member};
          for(const key of ["name","email","phone","birthday","avatar"]) {
            if(typeof saved.member[key]==="string") member[key]=saved.member[key];
          }
          state.member=member;
        }
        if(typeof saved.expiry==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(saved.expiry)) state.expiry=saved.expiry;
        if(typeof saved.membershipStatus==="string") state.membershipStatus=saved.membershipStatus;
        state.bookings=(saved.bookings||[]).map(booking=>{
          if(!booking||typeof booking!=="object"||Array.isArray(booking)) throw new Error("Shared member bookings contain an invalid record.");
          const classId=String(booking.classId||""), date=String(booking.date||"");
          return {
            ...booking,id:String(booking.id||`member-booking:${classId}:${date}`),
            classId,memberId:String(booking.memberId||"current-member"),
            memberName:String(booking.memberName||state.member.name||"GymCare Member"),
            date,status:booking.status==="checked-in"?"checked-in":"booked"
          };
        });
        const memberRecord=(sharedState.adminMembers||[]).find(member=>member.id==="current-member"||member.email===state.member.email);
        if(memberRecord) Object.assign(memberRecord,{
          name:state.member.name,email:state.member.email,status:state.membershipStatus,
          expires:state.expiry
        });
      }
      function restoreAdminWorkspace(workspace) {
        if(workspace===null||workspace===undefined) return;
        if(!workspace||typeof workspace!=="object"||Array.isArray(workspace)) {
          throw new Error("Shared admin workspace has an invalid format.");
        }
        const classes=workspace.classes===undefined?[]:normalizeAdminClasses({classes:workspace.classes});
        const staff=workspace.staff===undefined?[]:normalizeAdminStaff({staff:workspace.staff});
        const plans=workspace.plans===undefined?null:normalizeAdminPlans({plans:workspace.plans});
        sharedState.adminClasses=classes;
        sharedState.adminStaff=staff;
        sharedState.adminPlans=plans;
        state.adminWorkspace=plans===null?{classes,staff}:{classes,staff,plans};
      }
      function persistAdminWorkspace() {
        state.adminWorkspace={
          classes:(sharedState.adminClasses||[]).map(cls=>({
            id:String(cls.id||""),name:String(cls.name||""),trainer:String(cls.trainer||""),
            trainerId:String(cls.trainerId||""),date:String(cls.date||""),time:String(cls.time||""),
            studio:String(cls.studio||""),capacity:Number(cls.capacity||0),type:String(cls.type||"strength"),
            status:String(cls.status||"Scheduled")
          })),
          staff:(sharedState.adminStaff||[]).map(person=>({
            id:String(person.id||""),trainerId:String(person.trainerId||person.id||""),
            name:String(person.name||"Staff member"),specialty:String(person.specialty||"GymCare trainer"),
            initials:String(person.initials||initials(person.name||"Staff member")),
            legacyTrainerNames:Array.isArray(person.legacyTrainerNames)?person.legacyTrainerNames.map(name=>String(name)).filter(Boolean):[],
            active:person.active!==false
          })),
          plans:(sharedState.adminPlans||[]).map(plan=>({
            id:String(plan.id||""),name:String(plan.name||""),price:Number(plan.price||0),
            billingPeriod:String(plan.billingPeriod||"month"),description:String(plan.description||""),
            active:plan.active!==false,subscribers:Number(plan.subscribers||0)
          }))
        };
        persist();
      }
      async function loadAdminDashboard() {
        if(!state.authenticated||state.role!=="admin") return false;
        $("#adminMessage").textContent="Loading dashboard…";
        try {
          const [dashboard,classes,plans,members,staff]=await Promise.all([
            apiRequest("/admin/dashboard"),apiRequest("/admin/classes"),apiRequest("/admin/plans"),
            apiRequest("/admin/members"),apiRequest("/admin/staff")
          ]);
          if(!state.authenticated||state.role!=="admin") return false;
          sharedState.adminDashboard=dashboard;
          sharedState.adminClasses=normalizeAdminClasses(classes);
          sharedState.adminPlans=normalizeAdminPlans(plans);
          sharedState.adminMembers=normalizeAdminMembers(members);
          const currentMember=sharedState.adminMembers.find(member=>member.id==="current-member"||member.email===state.member.email);
          if(currentMember) Object.assign(currentMember,{name:state.member.name,email:state.member.email,status:state.membershipStatus,expires:state.expiry});
          sharedState.adminStaff=normalizeAdminStaff(staff);
          persistAdminWorkspace();
          $("#adminMessage").textContent="";
          renderAdminDashboard();
          await loadAdminTrend(selectedAdminRange);
          showAdminSection(activeAdminSection);
          return true;
        } catch(error) {
          if(error.status===401) { logout(error.message); return false; }
          $("#adminMessage").textContent=error.message;
          return false;
        }
      }
      async function refreshAdminWorkspace(button) {
        if(!state.authenticated||state.role!=="admin") return;
        const label=$("#adminRefreshLabel");
        if(adminRefreshTimer) clearTimeout(adminRefreshTimer);
        button.disabled=true;
        button.setAttribute("aria-busy","true");
        button.classList.remove("is-refreshed","is-refresh-error");
        button.classList.add("is-refreshing");
        label.textContent="Refreshing…";
        try {
          let stateSyncError=null;
          try {
            syncAdminMemberStateFromStorage();
          } catch(error) {
            stateSyncError=error;
          }
          const refreshed=await loadAdminDashboard();
          if(!state.authenticated||state.role!=="admin") return;
          button.classList.remove("is-refreshing");
          if(refreshed&&stateSyncError) {
            button.classList.add("is-refresh-error");
            label.textContent="Partial";
            $("#adminMessage").textContent=`${stateSyncError.message} Staff data was refreshed.`;
          } else {
            button.classList.add(refreshed?"is-refreshed":"is-refresh-error");
            label.textContent=refreshed?"Updated":"Try again";
          }
        } catch(error) {
          $("#adminMessage").textContent=error.message;
          button.classList.remove("is-refreshing");
          button.classList.add("is-refresh-error");
          label.textContent="Try again";
        } finally {
          button.disabled=false;
          button.setAttribute("aria-busy","false");
          if(state.authenticated&&state.role==="admin") {
            adminRefreshTimer=window.setTimeout(()=>{
              if(!button.isConnected) return;
              button.classList.remove("is-refreshed","is-refresh-error");
              label.textContent="Refresh";
            },1700);
          }
        }
      }
      function openAdminClassDialog(classId="") {
        if(!state.authenticated||state.role!=="admin") return;
        const existing=(sharedState.adminClasses||[]).find(cls=>cls.id===classId);
        if(classId&&!existing) { $("#adminMessage").textContent="That class is no longer available."; return; }
        const staff=sharedState.adminStaff||[];
        const trainerOptions=staff.flatMap(person=>{
          const options=[`<option value="${escapeHtml(person.name)}"${existing?.trainer===person.name?" selected":""}>${escapeHtml(person.name)}</option>`];
          for(const legacyName of person.legacyTrainerNames||[]) {
            options.push(`<option value="${escapeHtml(legacyName)}"${existing?.trainer===legacyName?" selected":""}>${escapeHtml(legacyName)}</option>`);
          }
          return options;
        }).join("");
        const root=$("#adminDialogRoot");
        root.innerHTML=`<div class="admin-dialog-backdrop" data-admin-dialog-close><section class="admin-dialog" role="dialog" aria-modal="true" aria-labelledby="adminClassDialogTitle"><h2 id="adminClassDialogTitle">${existing?"Edit class":"Add class"}</h2><p>Set the schedule details and trainer assignment.</p><form id="adminClassForm" class="admin-dialog-form"><input type="hidden" name="id" value="${escapeHtml(existing?.id||"")}"><label class="admin-dialog-field full"><span>Class name</span><input name="name" required maxlength="70" value="${escapeHtml(existing?.name||"")}"></label><label class="admin-dialog-field"><span>Trainer</span><select name="trainer" required>${trainerOptions}</select></label><label class="admin-dialog-field"><span>Date</span><input name="date" type="date" required value="${escapeHtml(existing?.date||dateKey(today))}"></label><label class="admin-dialog-field"><span>Time</span><input name="time" required maxlength="30" value="${escapeHtml(existing?.time||"")}"></label><label class="admin-dialog-field"><span>Studio</span><input name="studio" required maxlength="40" value="${escapeHtml(existing?.studio||"")}"></label><label class="admin-dialog-field full"><span>Capacity</span><input name="capacity" type="number" min="1" step="1" required value="${escapeHtml(existing?.capacity||18)}"></label><div id="adminDialogMessage" class="admin-message full" role="status" aria-live="polite"></div><div class="admin-dialog-actions full"><button class="btn btn-outline" type="button" data-admin-dialog-close>Cancel</button><button class="btn btn-primary" type="submit">${existing?"Save changes":"Add class"}</button></div></form></section></div>`;
        const form=$("#adminClassForm");
        form.addEventListener("submit",async event=>{
          event.preventDefault();
          if(!state.authenticated||state.role!=="admin") return;
          const fields=new FormData(form), id=String(fields.get("id")||"");
          const body={name:String(fields.get("name")||"").trim(),trainer:String(fields.get("trainer")||""),date:String(fields.get("date")||""),time:String(fields.get("time")||"").trim(),studio:String(fields.get("studio")||"").trim(),capacity:Number(fields.get("capacity"))};
          const button=form.querySelector('button[type="submit"]');
          button.disabled=true;
          try {
            await apiRequest(id?`/admin/classes/${encodeURIComponent(id)}`:"/admin/classes",{method:id?"PATCH":"POST",body:JSON.stringify(body)});
            root.textContent="";
            await loadAdminDashboard();
          } catch(error) {
            if(error.status===401) { logout(error.message); return; }
            $("#adminDialogMessage").textContent=error.message;
            button.disabled=false;
          }
        });
      }
      async function deleteAdminClass(classId) {
        if(!state.authenticated||state.role!=="admin") return;
        const cls=(sharedState.adminClasses||[]).find(item=>item.id===classId);
        if(!cls||!window.confirm(`Delete ${cls.name} from the schedule?`)) return;
        try {
          await apiRequest(`/admin/classes/${encodeURIComponent(classId)}`,{method:"DELETE"});
          await loadAdminDashboard();
        } catch(error) {
          if(error.status===401) { logout(error.message); return; }
          $("#adminMessage").textContent=error.message;
        }
      }
      function openAdminPlanDialog(planId="",trigger) {
        if(!state.authenticated||state.role!=="admin") return;
        const existing=planId?(sharedState.adminPlans||[]).find(plan=>String(plan.id)===String(planId)):null;
        if(planId&&!existing) { $("#adminMessage").textContent="That membership plan is no longer available."; return; }
        adminDialogTrigger=trigger||null;
        const isEdit=Boolean(existing);
        $("#adminDialogRoot").innerHTML=`<div class="admin-dialog-backdrop" data-admin-dialog-close><section class="admin-dialog admin-plan-dialog" role="dialog" aria-modal="true" aria-labelledby="adminPlanDialogTitle"><h2 id="adminPlanDialogTitle">${isEdit?"Edit membership plan":"Add membership plan"}</h2><p>Configure the plan details and pricing.</p><form id="adminPlanForm" class="admin-dialog-form admin-plan-dialog-form"><input type="hidden" name="id" value="${escapeHtml(existing?.id||"")}"><label class="admin-dialog-field full"><span>Plan name</span><input id="adminPlanName" name="name" required maxlength="48" value="${escapeHtml(existing?.name||"")}" placeholder="Plan name"></label><label class="admin-dialog-field"><span>Duration / billing</span><input id="adminPlanBillingPeriod" name="billingPeriod" required maxlength="48" value="${escapeHtml(existing?.billingPeriod||"")}" placeholder="30 Days · Recurring"></label><label class="admin-dialog-field"><span>Price (USD)</span><input id="adminPlanPrice" name="price" type="number" min="0" step="0.01" required value="${existing?escapeHtml(existing.price):""}" placeholder="0.00"></label><label class="admin-dialog-field full"><span>Short description</span><textarea id="adminPlanDescription" name="description" rows="3" required maxlength="180" placeholder="Describe the membership benefits">${escapeHtml(existing?.description||"")}</textarea></label><div id="adminDialogMessage" class="admin-message full" role="status" aria-live="polite"></div><div class="admin-dialog-actions full"><button class="btn btn-outline" type="button" data-admin-dialog-close>Cancel</button><button class="btn admin-plan-add-button" type="submit">${isEdit?"Save changes":"Add Plan"}</button></div></form></section></div>`;
        const form=$("#adminPlanForm");
        form.addEventListener("submit",saveAdminPlan);
        $("#adminPlanName").focus();
      }
      async function saveAdminPlan(event) {
        event.preventDefault();
        if(!state.authenticated||state.role!=="admin") return;
        const form=event.currentTarget, fields=new FormData(form);
        const id=String(fields.get("id")||"");
        const body={
          name:String(fields.get("name")||"").trim(),
          billingPeriod:String(fields.get("billingPeriod")||"").trim(),
          price:Number(fields.get("price")),
          description:String(fields.get("description")||"").trim()
        };
        if(!body.name||!body.billingPeriod||!body.description||!Number.isFinite(body.price)||body.price<0) {
          $("#adminDialogMessage").textContent="Enter a plan name, billing period, valid price and description.";
          return;
        }
        const button=form.querySelector('button[type="submit"]');
        button.disabled=true;
        try {
          await apiRequest(id?`/admin/plans/${encodeURIComponent(id)}`:"/admin/plans",{method:id?"PATCH":"POST",body:JSON.stringify(body)});
          closeAdminDialog();
          await loadAdminDashboard();
        } catch(error) {
          if(error.status===401) { logout(error.message); return; }
          $("#adminDialogMessage").textContent=error.message;
        } finally {
          if(button.isConnected) button.disabled=false;
        }
      }
      async function toggleAdminPlan(button) {
        if(!state.authenticated||state.role!=="admin") return;
        const id=button.dataset.planId, active=button.dataset.planActive==="true";
        button.disabled=true;
        try {
          await apiRequest(`/admin/plans/${encodeURIComponent(id)}`,{method:"PATCH",body:JSON.stringify({active})});
          await loadAdminDashboard();
        } catch(error) {
          if(error.status===401) { logout(error.message); return; }
          $("#adminMessage").textContent=error.message;
          button.disabled=false;
        }
      }
      function renderTrainerDateSelection() {
        const selectedDate=new Date(`${selectedTrainerDate}T12:00:00`);
        $("#trainerSelectedDate").textContent=`${selectedTrainerDayOffset===0?"Today":"Upcoming"} · ${formatDate(selectedDate,{month:"short",day:"numeric"})}`;
        $("#trainerTodayDate").textContent=formatDate(today,{weekday:"long",month:"long",day:"numeric",year:"numeric"}).toUpperCase();
        $$("[data-trainer-date]").forEach(button=>{
          const active=button.dataset.trainerDate===(selectedTrainerDayOffset===0?"today":"next");
          button.classList.toggle("active",active);
          button.setAttribute("aria-pressed",String(active));
        });
      }
      function renderTrainerNote(classId) {
        const input=$("#trainerNoteInput");
        if(input) input.value="";
        $("#trainerNoteMessage").textContent="";
      }
      function switchTrainerPage(page,focusComposer=false) {
        const pages=["overview","schedule","roster","notes"];
        if(!trainerUiState||!pages.includes(page)) return;
        trainerUiState.activePage=page;
        $$("#trainerView .trainer-nav-item[data-trainer-page]").forEach(item=>{
          const active=item.dataset.trainerPage===page;
          item.classList.toggle("active",active);
          if(active) item.setAttribute("aria-current","page");
          else item.removeAttribute("aria-current");
        });
        $$("#trainerView [data-trainer-panel]").forEach(panel=>{
          panel.hidden=panel.dataset.trainerPanel!==page;
        });
        if(focusComposer) $("#trainerNoteInput").focus({preventScroll:true});
      }
      function createTrainerDemoState() {
        const createMembers=(records)=>records.map(([name,status,tag,attention])=>({name,status,tag,attention:Boolean(attention)}));
        return {
          classes:[
            {name:"Functional Strength",time:"08:00 - 08:45 AM",studio:"Studio A",booked:14,capacity:16,status:"Completed",members:createMembers([
              ["Avery Kim","Checked-in","Squat Depth"],["Noah Patel","Checked-in","Hip Hinge · Form"],["Mia Chen","Checked-in","Mobility · Core"],["Eli Brooks","Checked-in","Conditioning · HIIT"],["Lena Park","Checked-in","Squat Depth"],["Owen Reed","Checked-in","Hip Hinge · Form"],["Zoe Rivera","Checked-in","Mobility · Core"],["Kai Morgan","Checked-in","Squat Depth"],["Ivy Nguyen","Checked-in","Shoulder Rehab"],["Leo Santos","Checked-in","Injury/Mod"],["Nora Davis","Pending","Hip Hinge · Form"],["Ezra Bell","Pending","Squat Depth"],["Aria Cole","Late","Shoulder Rehab",true],["Finn Gray","Absent","Injury/Mod",true]
            ])},
            {name:"Mobility & Core",time:"12:00 - 12:45 PM",studio:"Movement Studio",booked:12,capacity:12,status:"Active",members:createMembers([
              ["Avery Kim","Checked-in","Mobility · Core"],["Noah Patel","Checked-in","Hip Hinge · Form"],["Mia Chen","Checked-in","Shoulder Rehab"],["Eli Brooks","Checked-in","Mobility · Core"],["Lena Park","Checked-in","Squat Depth"],["Owen Reed","Checked-in","Hip Hinge · Form"],["Zoe Rivera","Checked-in","Mobility · Core"],["Kai Morgan","Checked-in","Injury/Mod"],["Ivy Nguyen","Checked-in","Shoulder Rehab"],["Leo Santos","Checked-in","Hip Hinge · Form"],["Nora Davis","Pending","Squat Depth"],["Ezra Bell","Late","Injury/Mod",true]
            ])},
            {name:"Strength & Mobility",time:"02:00 - 02:45 PM",studio:"Studio B",booked:12,capacity:14,status:"Upcoming",members:createMembers([
              ["Avery Kim","Checked-in","Squat Depth"],["Noah Patel","Checked-in","Hip Hinge · Form"],["Mia Chen","Checked-in","Shoulder Rehab"],["Eli Brooks","Checked-in","Mobility · Core"],["Lena Park","Checked-in","Squat Depth"],["Owen Reed","Checked-in","Hip Hinge · Form"],["Zoe Rivera","Checked-in","Mobility · Core"],["Kai Morgan","Checked-in","Injury/Mod"],["Ivy Nguyen","Checked-in","Shoulder Rehab"],["Leo Santos","Pending","Squat Depth"],["Nora Davis","Late","Hip Hinge · Form",true],["Ezra Bell","Absent","Injury/Mod",true]
            ])},
            {name:"Core & Conditioning",time:"06:00 - 06:45 PM",studio:"Performance Floor",booked:10,capacity:14,status:"Upcoming",members:createMembers([
              ["Avery Kim","Checked-in","Squat Depth"],["Noah Patel","Checked-in","Hip Hinge · Form"],["Mia Chen","Checked-in","Shoulder Rehab"],["Eli Brooks","Checked-in","Conditioning · HIIT"],["Lena Park","Checked-in","Injury/Mod"],["Owen Reed","Checked-in","Hip Hinge · Form"],["Zoe Rivera","Checked-in","Mobility · Core"],["Kai Morgan","Pending","Squat Depth"],["Ivy Nguyen","Late","Shoulder Rehab",true],["Leo Santos","Absent","Injury/Mod",true]
            ])}
          ],
          selectedClass:3,
          activePage:"overview",
          formChecks:[
            {name:"Nora Davis",focus:"Hip hinge · brace control",date:"Today · 6:00 PM",status:"Pending"},
            {name:"Ivy Nguyen",focus:"Overhead range · shoulder",date:"Today · 6:00 PM",status:"Pending"},
            {name:"Mia Chen",focus:"Squat depth · retest",date:"Dec 19",status:"Pending"},
            {name:"Leo Santos",focus:"Injury modification · range",date:"Today · 2:00 PM",status:"Pending"},
            {name:"Ezra Bell",focus:"Hip hinge · spinal position",date:"Today · 2:00 PM",status:"Pending"},
            {name:"Kai Morgan",focus:"Squat depth · tempo",date:"Dec 19",status:"Cleared"}
          ],
          notes:[
            {member:"Ivy Nguyen",tag:"Shoulder Rehab",text:"Keep the press pain-free and stay within the comfortable range.",followUp:true,date:addDays(today,-1)},
            {member:"Avery Kim",tag:"Strength · Squat",text:"Strong depth today. Add a controlled pause on the next working set.",followUp:true,date:addDays(today,-1)},
            {member:"Mia Chen",tag:"Mobility · Core",text:"Core bracing stayed consistent through the full mobility flow.",followUp:false,date:addDays(today,-2)}
          ]
        };
      }
      function initializeTrainerSpace() {
        trainerUiState=createTrainerDemoState();
        selectedTrainerClassId=String(trainerUiState.selectedClass);
        activeTrainerFilter="all";
        $("#trainerRosterSearch").value="";
        $("#trainerGreeting").textContent="Good morning, Marcus";
        renderTrainerDateSelection();
        renderTrainerClasses();
        renderTrainerRoster();
        renderTrainerFormChecks();
        renderTrainerNotes();
        renderTrainerSummary();
        switchTrainerPage("overview");
      }
      function saveTrainerNote() {
        if(!state.authenticated||state.role!=="trainer"||!trainerUiState) return;
        const text=$("#trainerNoteInput").value.trim();
        if(!text) {
          $("#trainerNoteMessage").textContent="Add a session note before saving.";
          $("#trainerNoteInput").focus();
          return;
        }
        trainerUiState.notes.unshift({
          member:$("#trainerNoteMember").value,
          tag:$("#trainerNoteTag").value,
          text,
          followUp:$("#trainerNoteFollowUp").checked,
          date:new Date()
        });
        $("#trainerNoteInput").value="";
        $("#trainerNoteMessage").textContent="Coaching note saved.";
        renderTrainerNotes();
      }
      function selectTrainerDate(day) {
        if(!state.authenticated||state.role!=="trainer") return;
        selectedTrainerDayOffset=day==="next"?1:0;
        selectedTrainerDate=dateKey(addDays(today,selectedTrainerDayOffset));
        renderTrainerDateSelection();
        $("#trainerClassMessage").textContent=selectedTrainerDayOffset?"Upcoming schedule selected.":"Today’s schedule selected.";
      }
      function renderTrainerSummary() {
        if(!trainerUiState) return;
        $("#trainerClassCount").textContent=trainerUiState.classes.length;
        $("#trainerBookedCount").textContent=trainerUiState.classes.reduce((total,cls)=>total+cls.booked,0);
        const checkedIn=trainerUiState.classes.reduce((total,cls)=>total+cls.members.filter(member=>member.status==="Checked-in").length,0);
        $("#trainerCheckedInCount").textContent=checkedIn;
        const pending=trainerUiState.formChecks.filter(item=>item.status==="Pending").length;
        $("#trainerPendingFormCount").textContent=pending;
        $("#trainerFormBadge").textContent=`${pending} to review`;
        $("#trainerOverviewScheduleCount").textContent=`${trainerUiState.classes.length} classes today`;
        $("#trainerOverviewRosterCount").textContent=`${checkedIn} confirmed`;
        $("#trainerOverviewRosterClass").textContent=`${trainerUiState.classes[trainerUiState.selectedClass].name} selected`;
        $("#trainerOverviewFormCount").textContent=`${pending} form checks need review`;
      }
      function renderTrainerClasses() {
        if(!trainerUiState) return;
        $("#trainerClasses").innerHTML=trainerUiState.classes.map((cls,index)=>{
          const ratio=Math.min(100,Math.round(cls.booked/cls.capacity*100));
          return `<article class="trainer-class-card${trainerUiState.selectedClass===index?" selected":""}" data-trainer-select-class="${index}" tabindex="0" aria-label="${escapeHtml(cls.name)}, ${escapeHtml(cls.status)}">
            <div class="trainer-class-top"><span class="trainer-class-time">${escapeHtml(cls.time)}</span><span class="trainer-class-status ${cls.status.toLowerCase()}">${escapeHtml(cls.status)}</span></div>
            <h3>${escapeHtml(cls.name)}</h3><p class="trainer-class-studio"><svg class="icon small"><use href="#i-home"/></svg>${escapeHtml(cls.studio)}</p>
            <div class="trainer-capacity-row"><span>Capacity</span><strong>${cls.booked}<i> / ${cls.capacity}</i></strong></div>
            <div class="trainer-capacity-track" role="progressbar" aria-label="${escapeHtml(cls.name)} capacity" aria-valuenow="${ratio}" aria-valuemin="0" aria-valuemax="100"><span style="width:${ratio}%"></span></div>
            <div class="trainer-class-actions"><button type="button" class="btn btn-outline trainer-open-roster" data-trainer-open-roster="${index}">Open Roster</button></div>
          </article>`;
        }).join("");
      }
      function renderTrainerRoster() {
        if(!trainerUiState) return;
        const cls=trainerUiState.classes[trainerUiState.selectedClass];
        const needle=$("#trainerRosterSearch").value.trim().toLowerCase();
        const members=cls.members.filter(member=>{
          const matchesFilter=activeTrainerFilter==="all"||(activeTrainerFilter==="checked-in"&&member.status==="Checked-in")||(activeTrainerFilter==="attention"&&(member.attention||member.status!=="Checked-in"));
          return matchesFilter&&member.name.toLowerCase().includes(needle);
        });
        const confirmed=cls.members.filter(member=>member.status==="Checked-in").length;
        $("#trainerRosterTitle").textContent="Check-in Roster";
        $("#trainerRosterClassHeader").innerHTML=`<div class="trainer-roster-class-info"><span class="trainer-class-status ${cls.status.toLowerCase()}">${escapeHtml(cls.status)}</span><div><strong>${escapeHtml(cls.name)}</strong><small>${escapeHtml(cls.time)} · ${escapeHtml(cls.studio)}</small></div></div><div class="trainer-roster-class-count"><strong>${confirmed}</strong><span>checked-in<br>of ${cls.booked} booked</span></div>`;
        $("#trainerRosterMessage").textContent=`${confirmed} checked-in / ${cls.booked} booked`;
        $("#trainerRoster").innerHTML=members.length?members.map(member=>{
          const index=cls.members.indexOf(member);
          const statusClass=member.status==="Checked-in"?"checked":member.status==="Late"?"late":member.status==="Absent"?"absent":member.status==="Walk-in"?"walkin":"pending";
          return `<div class="trainer-member-row">
            <span class="trainer-member-avatar">${initials(member.name)}</span>
            <span class="trainer-member-details"><strong>${escapeHtml(member.name)}</strong><span class="trainer-member-tag">${escapeHtml(member.tag)}</span></span>
            ${member.attention?'<span class="trainer-attention-mark" aria-label="Needs attention">!</span>':""}
            <select class="trainer-attendance-select ${statusClass}" data-trainer-attendance="${index}" aria-label="Attendance for ${escapeHtml(member.name)}">
              ${["Checked-in","Pending","Late","Absent","Walk-in"].map(status=>`<option${member.status===status?" selected":""}>${status}</option>`).join("")}
            </select>
          </div>`;
        }).join(""):'<div class="trainer-roster-empty">No members match this filter.</div>';
      }
      function setTrainerFilter(filter) {
        activeTrainerFilter=filter;
        $$("[data-trainer-filter]").forEach(button=>{
          const active=button.dataset.trainerFilter===filter;
          button.classList.toggle("active",active);
          button.setAttribute("aria-pressed",String(active));
        });
        renderTrainerRoster();
      }
      function renderTrainerFormChecks() {
        if(!trainerUiState) return;
        $("#trainerFormCheckList").innerHTML=trainerUiState.formChecks.map((item,index)=>`<article class="trainer-form-item">
          <span class="trainer-form-icon">${item.status==="Cleared"?"✓":"↗"}</span>
          <span class="trainer-form-details"><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.focus)} · ${escapeHtml(item.date)}</small></span>
          <button type="button" class="trainer-form-status ${item.status==="Cleared"?"cleared":"pending"}" data-trainer-form-check="${index}" aria-label="${item.status==="Cleared"?"Reopen":"Clear"} form check for ${escapeHtml(item.name)}">${item.status}</button>
        </article>`).join("");
      }
      function renderTrainerNotes() {
        if(!trainerUiState) return;
        const notes=trainerUiState.notes;
        const memberNames=[...new Set(trainerUiState.classes.flatMap(cls=>cls.members.map(member=>member.name)))];
        const memberSelect=$("#trainerNoteMember");
        const previous=memberSelect.value;
        memberSelect.innerHTML=memberNames.map(name=>`<option>${escapeHtml(name)}</option>`).join("");
        if(memberNames.includes(previous)) memberSelect.value=previous;
        $("#trainerNoteList").innerHTML=notes.slice(0,4).map(note=>`<article class="trainer-note-item">
          <span class="trainer-note-avatar">${initials(note.member)}</span>
          <div class="trainer-note-copy"><div class="trainer-note-meta"><strong>${escapeHtml(note.member)}</strong><time>${escapeHtml(formatDate(note.date,{month:"short",day:"numeric"}))}</time></div>
            <span class="trainer-note-tag">${escapeHtml(note.tag)}</span><p>${escapeHtml(note.text)}</p>
            <span class="trainer-note-status ${note.followUp?"follow-up":"cleared"}">${note.followUp?"Follow up next class":"Cleared"}</span>
          </div>
        </article>`).join("");
        $("#trainerNotesBadge").textContent=notes.length;
        $("#trainerNoteTotal").textContent=`${notes.length} notes`;
        $("#trainerOverviewNoteCount").textContent=`${notes.length} coaching notes`;
      }
      function selectTrainerClass(index) {
        if(!trainerUiState||!trainerUiState.classes[index]) return;
        trainerUiState.selectedClass=index;
        selectedTrainerClassId=String(index);
        renderTrainerClasses();
        renderTrainerRoster();
        renderTrainerSummary();
      }
      function updateTrainerAttendance(select) {
        if(!trainerUiState) return;
        const member=trainerUiState.classes[trainerUiState.selectedClass].members[Number(select.dataset.trainerAttendance)];
        if(!member) return;
        member.status=select.value;
        renderTrainerRoster();
        renderTrainerSummary();
        renderTrainerClasses();
      }
      async function completeLogin(email, password) {
        try {
          const result=await login(email,password);
          currentUser=result.user; authToken=result.token; state.role=result.user.role;
          state.authenticated=true;
          if(state.role==="member") {
            state.member.name=result.user.name||state.member.name;
            state.member.email=result.user.email||email;
          }
          persist(); renderAll(); showRoleView(state.role);
        } catch (error) {
          $("#authMessage").textContent=error.status===401?"Email or password is incorrect.":error.message;
        }
      }
      function logout(message="") {
        state.authenticated=false; state.role=null; currentUser=null; authToken="";
        persist(); showAuth(message);
      }

      function updateUnread() {
        const count = state.notifications.filter(item => item.unread).length;
        $("#navUnread").textContent = count; $("#topUnread").textContent = count;
        $("#navUnread").classList.toggle("hidden", count === 0); $("#topUnread").classList.toggle("hidden", count === 0);
      }
      function updateMemberIdentity() {
        const name = state.member.name || "GymCare Member";
        $("#sidebarName").textContent = name; $("#passMemberName").textContent = name;
        $("#profileHeading").textContent = name; $("#welcomeTitle").textContent = `Good ${new Date().getHours()<12?"morning":new Date().getHours()<18?"afternoon":"evening"}, ${name.split(" ")[0]} 👋`;
        $("#topGreeting").textContent = `Good ${new Date().getHours()<12?"morning":new Date().getHours()<18?"afternoon":"evening"}, ${name.split(" ")[0]}`;
        $("#sidebarAvatar").innerHTML = state.member.avatar ? `<img src="${state.member.avatar}" alt="">` : escapeHtml(initials(name));
        $("#topAvatar").innerHTML = state.member.avatar ? `<img src="${state.member.avatar}" alt="">` : escapeHtml(initials(name));
        $("#profileAvatar").innerHTML = state.member.avatar ? `<img src="${state.member.avatar}" alt="">` : escapeHtml(initials(name));
        $("#avatarButtonText").textContent = state.member.avatar ? "Change Photo" : "Upload Photo";
        $("#profileName").value = name; $("#profileEmail").value = state.member.email || ""; $("#profilePhone").value = state.member.phone || ""; $("#profileBirthday").value = state.member.birthday || "";
        $("#topDate").textContent = formatDate(today, {weekday:"long",month:"long",day:"numeric",year:"numeric"});
      }
      function updateMembership() {
        const remaining = daysRemaining();
        const status = effectiveMembershipStatus();
        const statusLabel = membershipStatusLabel(status);
        const statusClass = status==="active" ? "pill-success" : status==="expired"||status==="suspended" ? "pill-danger" : "pill-warning";
        const statusPill=$("#membershipStatus"), planStatus=$("#membershipPlanStatus"), alert=$("#membershipAlert");
        statusPill.classList.remove("pill-success","pill-warning","pill-danger");
        statusPill.classList.add(statusClass);
        statusPill.innerHTML=`<span>●</span> ${escapeHtml(statusLabel)}`;
        planStatus.classList.remove("pill-success","pill-warning","pill-danger");
        planStatus.classList.add(statusClass);
        planStatus.textContent=`● ${statusLabel.toUpperCase()} PLAN`;
        alert.classList.toggle("hidden",status==="active"&&remaining>7);
        alert.classList.toggle("expired",status==="expired"||status==="suspended");
        alert.textContent=status==="expired"||remaining===0
          ?"Your membership has expired. Renew to restore access."
          :status!=="active"
            ?`Your membership status is ${statusLabel.toLowerCase()}. Please contact GymCare for assistance.`
            :`Your membership expires in ${remaining} days. Renew soon to keep your access active.`;
        $("#expiryDate").textContent = formatDate(new Date(`${state.expiry}T12:00:00`), {month:"short",day:"numeric",year:"numeric"});
        $("#daysLeft").textContent = `${remaining} days`;
        $("#membershipDaysLabel").textContent = `${remaining} days left`;
        $("#membershipExpiry").textContent = `Renews ${formatDate(new Date(`${state.expiry}T12:00:00`), {month:"short",day:"numeric"})}`;
        $("#membershipProgress").style.width = `${Math.max(3,Math.min(100,remaining/90*100))}%`;
      }
      function renderPlans() {
        const plans = [{name:"Essential", detail:"Gym access · 8 classes/month",price:29},{name:"Performance Plus",detail:"Unlimited gym & group classes",price:49},{name:"Elite Annual",detail:"All access · 1:1 coaching session",price:499}];
        $("#planOptions").innerHTML = plans.map((plan,index)=>`<div class="plan-option"><div><strong>${plan.name} ${index===1?'<span class="pill pill-mint pill-current">CURRENT</span>':""}</strong><span>${plan.detail}</span></div><div><div class="price">$${plan.price}${index===2?"/ yr":"/ mo"}</div>${index!==1?`<button class="text-link plan-choose" data-plan="${plan.name}">Choose plan →</button>`:""}</div></div>`).join("");
      }
      function renderCalendar() {
        const year = calendarDate.getFullYear(), month = calendarDate.getMonth();
        ensureMonthSchedule(year, month);
        $("#calendarMonthTitle").textContent = formatDate(calendarDate,{month:"long",year:"numeric"});
        const firstWeekday = new Date(year,month,1).getDay(), daysInMonth = new Date(year,month+1,0).getDate();
        const prevMonthDays = new Date(year,month,0).getDate();
        const cells = [];
        for(let i=0;i<42;i++){
          let day, date, outside=false;
          if(i<firstWeekday){day=prevMonthDays-firstWeekday+i+1;date=new Date(year,month-1,day);outside=true;}
          else if(i>=firstWeekday+daysInMonth){day=i-firstWeekday-daysInMonth+1;date=new Date(year,month+1,day);outside=true;}
          else {day=i-firstWeekday+1;date=new Date(year,month,day);}
          const key=dateKey(date), ids=sampleSchedule[key]||[];
          const events=ids.slice(0,2).map(id=>{const c=classCatalog.find(item=>item.id===id);return c?`<span class="calendar-event class-${c.type}" title="${escapeHtml(c.name)}">${escapeHtml(c.name.split(" ")[0])}</span>`:"";}).join("");
          cells.push(`<button class="calendar-day${outside?" outside":""}${key===dateKey(today)?" today":""}${key===selectedDate?" selected":""}" data-date="${key}" aria-label="${formatDate(date,{month:"long",day:"numeric",year:"numeric"})}${ids.length?`, ${ids.length} classes`:""}"><span class="day-number">${day}</span><span class="calendar-dots">${events}</span></button>`);
        }
        $("#calendarGrid").innerHTML = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].map(day=>`<div class="calendar-weekday">${day}</div>`).join("")+cells.join("");
        renderDayPanel();
      }
      function bookedClassIds(date) { return state.bookings.filter(item=>item.date===date).map(item=>item.classId); }
      function seatsLeft(cls, date) {
        const reservations = state.bookings.filter(item=>item.classId===cls.id && (!date || item.date===date)).length;
        return Math.max(0, cls.capacity-cls.seats-reservations);
      }
      function renderDayPanel() {
        const date = new Date(`${selectedDate}T12:00:00`), schedule = sampleSchedule[selectedDate]||[];
        const classIds = [...new Set([...schedule,...bookedClassIds(selectedDate)])];
        const dateLabel = formatDate(date,{weekday:"long",month:"long",day:"numeric"});
        const cards = classIds.map(id=>{
          const cls=classCatalog.find(item=>item.id===id); if(!cls)return "";
          const booked=bookedClassIds(selectedDate).includes(id);
          const other=classIds.filter(otherId=>otherId!==id).map(otherId=>classCatalog.find(c=>c.id===otherId)).filter(Boolean);
          const conflict=other.some(otherClass=>classesOverlap(cls,otherClass));
          const seatCount=seatsLeft(cls,selectedDate);
          return `<div class="day-class"><div class="day-class-top"><div><strong>${escapeHtml(cls.name)}</strong><div class="class-meta">${escapeHtml(cls.time)} · ${escapeHtml(cls.duration)}<br>${escapeHtml(cls.studio)} · Coach ${escapeHtml(cls.coach)}</div></div><span class="pill seat-pill ${seatCount<=3?"pill-warning":"pill-mint"}">${seatCount} left</span></div>${conflict?'<div class="conflict-note">Time conflict · another class is scheduled at this time</div>':""}<button class="btn ${booked?"btn-danger":"btn-primary"}" data-book="${cls.id}" data-date="${selectedDate}" ${(!booked&&seatCount===0)||conflict?"disabled":""}>${booked?"Cancel booking":"Book this class"}</button></div>`;
        }).join("");
        $("#dayPanel").innerHTML=`<div class="eyebrow">DAY SCHEDULE</div><h3>${dateLabel}</h3><p>${classIds.length?`${classIds.length} ${classIds.length===1?"class":"classes"} available`:"A rest day is a good day, too."}</p>${cards||`<div class="empty-state day-empty"><svg class="icon large"><use href="#i-dumbbell"/></svg><div>No classes scheduled</div><p>Explore the class calendar to find your next session.</p></div>`}`;
      }
      function renderClassCards(target, ids, date) {
        const selectedIds=ids||classCatalog.map(item=>item.id);
        const output=selectedIds.map(id=>{
          const cls=classCatalog.find(item=>item.id===id); if(!cls)return "";
          const bookingDate=date||selectedDate;
          const booked=state.bookings.some(item=>item.classId===id && item.date===bookingDate);
          const capacity=seatsLeft(cls,bookingDate);
          return `<article class="card class-card"><div class="class-card-top"><span class="pill class-${cls.type}">${cls.type[0].toUpperCase()+cls.type.slice(1)}</span><span class="seat-count">${capacity} spots left</span></div><h3>${escapeHtml(cls.name)}</h3><p>${escapeHtml(cls.description)}</p><p class="class-card-details">${escapeHtml(cls.time)} · ${escapeHtml(cls.duration)}<br>${escapeHtml(cls.studio)} · Coach ${escapeHtml(cls.coach)}</p><div class="class-footer"><span class="seat-count">● Live availability</span><button class="btn ${booked?"btn-danger":"btn-primary"}" data-book="${cls.id}" data-date="${bookingDate}">${booked?"Cancel":"Book class"}</button></div></article>`;
        }).join("");
        $(target).innerHTML=output||`<article class="card empty-state class-empty-state">No bookings yet. Browse classes to find your next session.</article>`;
      }
      function renderBookings() {
        const output=state.bookings.map(booking=>{
          const cls=classCatalog.find(item=>item.id===booking.classId); if(!cls)return "";
          const date=new Date(`${booking.date}T12:00:00`);
          return `<article class="card class-card"><div class="class-card-top"><span class="pill class-${cls.type}">${cls.type[0].toUpperCase()+cls.type.slice(1)}</span><span class="pill pill-success booking-pill">Booked</span></div><h3>${escapeHtml(cls.name)}</h3><p>${escapeHtml(formatDate(date,{weekday:"long",month:"short",day:"numeric"}))} · ${escapeHtml(cls.time)}<br>${escapeHtml(cls.studio)} · Coach ${escapeHtml(cls.coach)}</p><div class="class-footer"><span class="seat-count">${escapeHtml(cls.duration)}</span><button class="btn btn-danger" data-book="${cls.id}" data-date="${booking.date}">Cancel booking</button></div></article>`;
        }).join("");
        $("#bookingList").innerHTML=output||`<article class="card empty-state booking-empty-state">No bookings yet. Browse classes to find your next session.</article>`;
      }
      function renderNotifications() {
        const notices=state.notifications;
        $("#notificationList").innerHTML=notices.length?notices.map(item=>`<article class="card notification${item.unread?" unread":""}"><div class="notification-icon"><svg class="icon"><use href="#i-bell"/></svg></div><div class="notification-content"><strong>${escapeHtml(item.title)}</strong><p>${escapeHtml(item.body)}</p><time>${escapeHtml(item.time)}</time></div><div class="notification-actions">${item.unread?`<button data-read="${escapeHtml(item.id)}">Mark read</button>`:""}<button class="notification-dismiss" data-delete-notice="${escapeHtml(item.id)}">Dismiss</button></div></article>`).join(""):`<article class="card empty-state"><svg class="icon large"><use href="#i-bell"/></svg><strong>You're all caught up</strong><p>New updates will show up here.</p></article>`;
        updateUnread();
      }
      const paymentDurations=[{months:3,name:"3 Months",price:147,save:"$0 savings"},{months:6,name:"6 Months",price:279,save:"Save $15"},{months:12,name:"1 Year",price:528,save:"Save $60"}];
      function renderPayments() {
        $("#durationOptions").innerHTML=paymentDurations.map(item=>`<label class="duration-option${selectedDuration===item.months?" selected":""}"><input type="radio" name="duration" value="${item.months}"${selectedDuration===item.months?" checked":""}><span class="duration-name">${item.name}<small class="duration-savings">${item.save}</small></span><span class="duration-price">$${item.price}</span></label>`).join("");
        $("#paymentTotal").textContent=`$${paymentDurations.find(item=>item.months===selectedDuration).price.toFixed(2)}`;
        $("#paymentHistory").innerHTML=state.payments.map(payment=>`<tr><td><strong>${escapeHtml(payment.id)}</strong></td><td>${escapeHtml(payment.date)}</td><td>${escapeHtml(payment.method)}</td><td><strong>${escapeHtml(payment.amount)}</strong></td><td><span class="pill pill-success table-status">${escapeHtml(payment.status)}</span></td></tr>`).join("")||`<tr><td colspan="5" class="muted table-empty">No payment history yet.</td></tr>`;
        $$(".method").forEach(button=>button.classList.toggle("selected",button.dataset.method===selectedMethod));
      }
      function renderSettings() { $$("[data-setting]").forEach(input=>input.checked=!!state.settings[input.dataset.setting]); }
      function renderAll() {
        updateMemberIdentity(); updateMembership(); renderPlans(); renderCalendar(); renderClassCards("#classList"); renderBookings(); renderNotifications(); renderPayments(); renderSettings();
        $("#classesAttended").textContent=state.attendance||12;
        $("#pass-qr").innerHTML=qrMarkup(49);
        const upcoming=addDays(today,(8-today.getDay())%7||1);
        $("#nextSessionDay").textContent=String(upcoming.getDate()).padStart(2,"0");
        $("#nextSessionMonth").textContent=formatDate(upcoming,{month:"short"}).toUpperCase();
      }
      function showPage(page) {
        if(!state.authenticated || state.role!=="member") return;
        $$(".page").forEach(section=>section.classList.toggle("active",section.id===`page-${page}`));
        $$(".nav-item[data-page]").forEach(button=>button.classList.toggle("active",button.dataset.page===page));
        if(page==="classes"){renderCalendar();renderClassCards("#classList");renderBookings();}
        if(page==="notifications")renderNotifications();
        window.scrollTo({top:0,behavior:"smooth"});
      }
      function switchClassTab(tab) {
        $$(".tab-button").forEach(button=>button.classList.toggle("active",button.dataset.classTab===tab));
        $$(".class-tab-content").forEach(element=>element.classList.add("hidden"));
        $(`#${tab}Tab`).classList.remove("hidden");
        if(tab==="bookings")renderBookings();
        if(tab==="browse")renderClassCards("#classList");
      }
      function bookClass(id,date) {
        const cls=classCatalog.find(item=>item.id===id); if(!cls)return;
        const bookedIndex=state.bookings.findIndex(item=>item.classId===id&&item.date===date);
        if(bookedIndex>=0){state.bookings.splice(bookedIndex,1);toast(`${cls.name} booking cancelled.`);}
        else {
          const currentIds=[...(sampleSchedule[date]||[]),...bookedClassIds(date)];
          const conflict=currentIds.some(otherId=>otherId!==id&&classesOverlap(cls,classCatalog.find(item=>item.id===otherId)));
          if(conflict){toast("This class conflicts with another session on your schedule.");return;}
          if(seatsLeft(cls,date)<=0){toast("This class is full. Please choose another session.");return;}
          state.bookings.push({
            id:`member-booking:${id}:${date}`,
            classId:id,date,memberId:"current-member",memberName:state.member.name,status:"booked"
          });
          toast(`You're booked for ${cls.name}!`);
        }
        persist();renderCalendar();renderClassCards("#classList");renderBookings();
      }
      function openModal(title,content) {
        const root=$("#modalRoot"); root.innerHTML=`<div class="modal-backdrop" data-close-modal><section class="modal" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}"><button class="modal-close" aria-label="Close dialog" data-close-modal><svg class="icon small"><use href="#i-plus"/></svg></button>${content}</section></div>`;
        $$(".modal-backdrop").forEach(backdrop=>backdrop.addEventListener("click",event=>{if(event.target===backdrop||event.target.closest("[data-close-modal]"))root.innerHTML="";}));
      }
      function openQr() {
        const status=effectiveMembershipStatus();
        const statusClass=status==="active"?"pill-success":status==="expired"||status==="suspended"?"pill-danger":"pill-warning";
        openModal("Digital member pass",`<div class="eyebrow qr-eyebrow">GYMCARE DIGITAL PASS</div><h2 class="qr-title">Scan to check in</h2><div class="qr-large">${qrMarkup(121)}</div><div class="qr-name">${escapeHtml(state.member.name)}</div><p class="qr-sub">Member ID · GP-2025-0842</p><div class="qr-active"><span class="pill ${statusClass}">● ${escapeHtml(membershipStatusLabel(status))} · ${daysRemaining()} days remaining</span></div>`);
      }
      function bindEvents() {
        $("#authForm").addEventListener("submit",event=>{
          event.preventDefault();
          const email=$("#authEmail").value.trim(), password=$("#authPassword").value;
          if(!email||!password){$("#authMessage").textContent="Please enter your email address and password.";return;}
          if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){$("#authMessage").textContent="Please enter a valid email address.";return;}
          $("#authMessage").textContent="";
          completeLogin(email,password);
        });
        $("#adminSubscriptionSearch").addEventListener("input",event=>{
          if(!state.authenticated||state.role!=="admin") return;
          $("#adminDashboardSubscriptions").innerHTML=subscriptionRows(event.target.value,true);
        });
        $("#adminStaffSearch").addEventListener("input",()=>{
          if(!state.authenticated||state.role!=="admin") return;
          renderAdminStaff();
        });
        $("#adminSubscriptionsSearch").addEventListener("input",event=>{
          if(!state.authenticated||state.role!=="admin") return;
          $("#adminSubscriptionsList").innerHTML=subscriptionRows(event.target.value);
        });
        $("#adminChartRange").addEventListener("change",event=>{
          if(!state.authenticated||state.role!=="admin") return;
          loadAdminTrend(event.target.value);
        });
        $("#adminReportRange").addEventListener("change",event=>{
          if(!state.authenticated||state.role!=="admin") return;
          loadAdminTrend(event.target.value);
        });
        $("#trainerNoteForm").addEventListener("submit",event=>{
          event.preventDefault();
          saveTrainerNote();
        });
        $("#trainerRosterSearch").addEventListener("input",()=>{
          if(state.authenticated&&state.role==="trainer") renderTrainerRoster();
        });
        $("#trainerRoster").addEventListener("change",event=>{
          const attendance=event.target.closest("[data-trainer-attendance]");
          if(attendance&&state.authenticated&&state.role==="trainer") updateTrainerAttendance(attendance);
        });
        $("#trainerView").addEventListener("click",event=>{
          const trainerPage=event.target.closest("[data-trainer-page]");
          const openPage=event.target.closest("[data-trainer-open-page]");
          const openRoster=event.target.closest("[data-trainer-open-roster]");
          if(!trainerPage&&!openPage&&!openRoster) return;
          event.preventDefault();
          if(!state.authenticated||state.role!=="trainer") return;
          if(trainerPage) switchTrainerPage(trainerPage.dataset.trainerPage);
          if(openPage) switchTrainerPage(openPage.dataset.trainerOpenPage);
          if(openRoster) {
            selectTrainerClass(Number(openRoster.dataset.trainerOpenRoster));
            switchTrainerPage("roster");
          }
        });
        document.addEventListener("click",event=>{
          const pageButton=event.target.closest("[data-page]");
          if(pageButton){if(!state.authenticated||state.role!=="member")return;const page=pageButton.dataset.page;showPage(page);return;}
          const action=event.target.closest("[data-action]");
          if(action?.dataset.action==="logout"){logout();return;}
          const trainerDay=event.target.closest("[data-trainer-date]");
          if(trainerDay){selectTrainerDate(trainerDay.dataset.trainerDate);return;}
          const addNote=event.target.closest("#trainerAddNote");
          if(addNote){switchTrainerPage("notes",true);return;}
          const filter=event.target.closest("[data-trainer-filter]");
          if(filter){setTrainerFilter(filter.dataset.trainerFilter);return;}
          const formCheck=event.target.closest("[data-trainer-form-check]");
          if(formCheck&&trainerUiState){
            const item=trainerUiState.formChecks[Number(formCheck.dataset.trainerFormCheck)];
            if(item){item.status=item.status==="Pending"?"Cleared":"Pending";renderTrainerFormChecks();renderTrainerSummary();}
            return;
          }
          const classCard=event.target.closest("[data-trainer-select-class]");
          if(classCard&&!event.target.closest("button")){selectTrainerClass(Number(classCard.dataset.trainerSelectClass));return;}
          const adminSection=event.target.closest("[data-admin-section]");
          if(adminSection){if(!state.authenticated||state.role!=="admin")return;showAdminSection(adminSection.dataset.adminSection);return;}
          const staffCard=event.target.closest("[data-admin-staff-id]");
          if(staffCard){if(!state.authenticated||state.role!=="admin")return;openAdminStaffDialog(staffCard.dataset.adminStaffId,staffCard);return;}
          const dialogClose=event.target.closest("[data-admin-dialog-close]");
          if(dialogClose&&(dialogClose===event.target||dialogClose.tagName==="BUTTON")){closeAdminDialog();return;}
          const adminAction=event.target.closest("[data-admin-action]");
          if(adminAction){
            if(!state.authenticated||state.role!=="admin")return;
            if(adminAction.dataset.adminAction==="refresh")refreshAdminWorkspace(adminAction);
            if(adminAction.dataset.adminAction==="report-print-preview")openAdminReportPrintPreview(adminAction);
            if(adminAction.dataset.adminAction==="report-print-confirm")window.print();
            if(adminAction.dataset.adminAction==="class-add")openAdminClassDialog();
            if(adminAction.dataset.adminAction==="class-edit")openAdminClassDialog(adminAction.dataset.classId);
            if(adminAction.dataset.adminAction==="class-delete")deleteAdminClass(adminAction.dataset.classId);
            if(adminAction.dataset.adminAction==="plan-add")openAdminPlanDialog("",adminAction);
            if(adminAction.dataset.adminAction==="plan-edit")openAdminPlanDialog(adminAction.dataset.planId,adminAction);
            if(adminAction.dataset.adminAction==="plan-toggle")toggleAdminPlan(adminAction);
            return;
          }
          if(!state.authenticated||state.role!=="member")return;
          if(action?.dataset.action==="qr"){openQr();return;}
          const book=event.target.closest("[data-book]");if(book){bookClass(book.dataset.book,book.dataset.date);return;}
          const day=event.target.closest("[data-date]");if(day){selectedDate=day.dataset.date;const date=new Date(`${selectedDate}T12:00:00`);calendarDate=new Date(date.getFullYear(),date.getMonth(),1);renderCalendar();return;}
          const mark=event.target.closest("[data-read]");if(mark){const item=state.notifications.find(note=>note.id===mark.dataset.read);if(item)item.unread=false;persist();renderNotifications();return;}
          const remove=event.target.closest("[data-delete-notice]");if(remove){state.notifications=state.notifications.filter(note=>note.id!==remove.dataset.deleteNotice);persist();renderNotifications();return;}
          const choose=event.target.closest(".plan-choose");if(choose){toast(`${choose.dataset.plan} selected. Choose a duration in My Payments to continue.`);showPage("payments");return;}
        });
        document.addEventListener("keydown",event=>{
          const classCard=event.target.closest("[data-trainer-select-class]");
          if(classCard&&(event.key==="Enter"||event.key===" ")){
            event.preventDefault();
            selectTrainerClass(Number(classCard.dataset.trainerSelectClass));
            return;
          }
          const dialog=$("#adminStaffDialog, #adminReportPrintDialog");
          if(!dialog||!state.authenticated||state.role!=="admin") return;
          if(event.key==="Escape") {
            event.preventDefault();
            closeAdminDialog();
            return;
          }
          if(event.key!=="Tab") return;
          const focusable=$$("button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex='-1'])",dialog);
          if(!focusable.length) return;
          const first=focusable[0],last=focusable[focusable.length-1];
          if(event.shiftKey&&document.activeElement===first) { event.preventDefault(); last.focus(); }
          else if(!event.shiftKey&&document.activeElement===last) { event.preventDefault(); first.focus(); }
        });
        $("#prevMonth").addEventListener("click",()=>{calendarDate=new Date(calendarDate.getFullYear(),calendarDate.getMonth()-1,1);renderCalendar();});
        $("#nextMonth").addEventListener("click",()=>{calendarDate=new Date(calendarDate.getFullYear(),calendarDate.getMonth()+1,1);renderCalendar();});
        $("#todayMonth").addEventListener("click",()=>{calendarDate=new Date(today.getFullYear(),today.getMonth(),1);selectedDate=dateKey(today);renderCalendar();});
        $$("[data-class-tab]").forEach(button=>button.addEventListener("click",()=>switchClassTab(button.dataset.classTab)));
        $("#bookClassJump").addEventListener("click",()=>switchClassTab("browse"));
        $("#markAllRead").addEventListener("click",()=>{state.notifications.forEach(note=>note.unread=false);persist();renderNotifications();toast("All notifications marked as read.");});
        $("#durationOptions").addEventListener("change",event=>{if(event.target.name==="duration"){selectedDuration=Number(event.target.value);renderPayments();}});
        $$(".method").forEach(button=>button.addEventListener("click",()=>{selectedMethod=button.dataset.method;renderPayments();}));
        $("#payNow").addEventListener("click",()=>{
          const option=paymentDurations.find(item=>item.months===selectedDuration);
          if(selectedMethod==="Gym Desk"){toast("Your payment is ready to complete at the GymCare front desk.");return;}
          state.payments.unshift({id:`GP-${Math.floor(10000+Math.random()*89999)}`,date:formatDate(new Date(),{month:"short",day:"2-digit",year:"numeric"}),method:selectedMethod,amount:`$${option.price.toFixed(2)}`,status:"Paid"});
          const currentExpiry=new Date(`${state.expiry}T12:00:00`), base=currentExpiry>new Date()?currentExpiry:new Date();
          base.setMonth(base.getMonth()+selectedDuration);state.expiry=dateKey(base);persist();renderAll();toast(`Payment successful via ${selectedMethod}. Membership extended!`);
        });
        $("#profileForm").addEventListener("submit",event=>{event.preventDefault();state.member.name=$("#profileName").value.trim()||"GymCare Member";state.member.email=$("#profileEmail").value.trim();state.member.phone=$("#profilePhone").value.trim();state.member.birthday=$("#profileBirthday").value;persist();renderAll();toast("Your profile has been updated.");});
        $("#avatarUpload").addEventListener("change",event=>{
          const file=event.target.files?.[0];if(!file)return;
          if(!file.type.startsWith("image/")){toast("Please choose an image file.");event.target.value="";return;}
          if(file.size>2*1024*1024){toast("Choose an image smaller than 2 MB.");event.target.value="";return;}
          const reader=new FileReader();reader.onload=()=>{if(typeof reader.result!=="string"){toast("We couldn't read that image. Please try again.");return;}state.member.avatar=reader.result;persist();updateMemberIdentity();toast("Profile photo saved.");};reader.onerror=()=>toast("We couldn't read that image. Please try again.");reader.readAsDataURL(file);
        });
        $$("[data-setting]").forEach(input=>input.addEventListener("change",()=>{state.settings[input.dataset.setting]=input.checked;persist();toast("Preference saved.");}));
        $("#resetDemo").addEventListener("click",()=>{openModal("Reset demo data",`<h2>Reset demo data?</h2><p>This restores the sample member, notifications, bookings and payment history on this device. You will be signed out.</p><div class="modal-actions"><button class="btn btn-outline" data-close-modal>Keep my data</button><button class="btn btn-danger" id="confirmReset">Reset demo data</button></div>`);$("#confirmReset").addEventListener("click",()=>{try{localStorage.removeItem(STORAGE_KEY);}catch(error){console.error("GymCare could not clear saved member data.",error);}state=defaultState();currentUser=null;authToken="";$("#modalRoot").innerHTML="";showAuth();renderAll();toast("Demo data reset.");});});
      }
      function bindGymShowcaseFallbacks() {
        $$(".gallery-photo").forEach(photo => {
          photo.onerror = () => {
            photo.hidden = true;
            photo.parentElement.classList.add("gallery-photo-failed");
          };
          if (photo.complete && photo.naturalWidth === 0) photo.onerror();
        });
      }
      bindGymShowcaseFallbacks();
      bindEvents();
      $("#pass-qr").innerHTML=qrMarkup(49);
      showAuth();
      renderAll();


      document.addEventListener("DOMContentLoaded", () => {
        const trainerView = document.getElementById("trainerView");
        if (!trainerView) return;

        trainerView.addEventListener("click", (event) => {
          const logoutBtn = event.target.closest("[data-trainer-logout], .trainer-logout");
          if (!logoutBtn) return;

          event.preventDefault();
          event.stopPropagation();

          state.authenticated = false;
          state.role = null;
          authToken = "";
          currentUser = null;
          showAuth("");
        });
      });
    })();
   
